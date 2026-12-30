/**
 * AI-to-Laser Studio Engine (AILASER) — Pure TypeScript, ZERO runtime dependencies.
 *
 * Transforms complex Adobe Illustrator (`.ai`), `.svg`, `.pdf`, or active Desk2D drawings
 * into 100% laser-cut-ready multi-operation CAD geometry (`CUT` / `SCORE` / `ENGRAVE`)
 * without losing fine artistic or technical details:
 *
 * 1. Smart Layer & Operation Classification (`CUT` / `SCORE` / `ENGRAVE` / `IGNORE`)
 *    with hidden Illustrator OCG layer filtering and per-layer overrides.
 * 2. Smart Open-Path Triage: auto-joins touching segments, auto-closes micro-gaps,
 *    routes internal open detail strokes to `SCORE`/`ENGRAVE` (or expands strokes to cut slots).
 * 3. Geometry Integrity: removes duplicate double-cuts & micro-segments, untangles
 *    self-intersections, and merges overlapping/crossing closed cut contours via 2D Booleans
 *    while preserving untouched native `Circle`, `Arc`, and `Polyline` entities.
 * 4. Floating Inner Island Detection & Automatic Stencil Bridges (Tabs): detects depth >= 2
 *    drop-out islands inside cutout holes and cuts crisp retention bridges into the enclosing hole.
 * 5. Laser Curve Optimizer: fits smooth tangent circular arcs (bulged polylines + native circles)
 *    to NURBS splines and dense polylines within strict chordal tolerance (default 0.03 mm) for
 *    smooth high-speed G02/G03 laser cutting and universal DXF R12/R2000/SVG compatibility.
 * 6. Inside-First Cut Ordering & Manufacturability QA (thin webs, tiny features, physical mm size).
 */
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import {
  booleanLoops2D,
  pointInPolygon,
  polygonSignedArea,
  subtractEachLoops2D,
  type Point2D,
  type PolylineVertex,
} from '@geom/index';
import {
  createBlankDocument,
  createId,
  entityBBox,
  explodeEntity,
  getCachedEllipsePoints,
  getCachedSplinePoints,
  getLayer,
  hexToRgb,
  translateEntity,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type CircleEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
} from '@core/index';
import { writeDxf } from '@dxf/index';
import { classifyCadName, hasCutWord, tokenizeCadName } from './laserCleanup';
import { LoopEdgeGrid } from './loopEdgeGrid';
import { NearestLoopEdge, PolygonBands } from './nearestLoopEdge';
import {
  detectStraightSlit,
  findDustItems,
  healPolygonNotchesAndCorners,
  LASER_HEAL_SHARP_CORNER_DEG,
  type HealDustItem,
  closedDustRings,
  createParityIndex,
  findEndGaps,
  insideByParity,
  LASER_JOIN_CONTACT_MM,
  type HealEndGap,
} from './laserHealGeometry';
import { trBi, trFmt } from '@core/i18n';
import { sheetThicknessMm } from './cutPathCheck';
import { classifyColorRole, classifyLayerAutoRole, isLaserLayerNameKnown } from './layerRoles';
import { LC_STUDIO, lcText } from './laserCleanText';
import { brokenOutlinePaths, findOutlineGapBridges, type OutlineGapBridge } from './outlineGaps';
export { classifyLayerAutoRole };

// ---------------------------------------------------------------------------------------------
// Public Types & Presets
// ---------------------------------------------------------------------------------------------

export type AiLaserRole = 'cut' | 'score' | 'engrave' | 'ignore';
export type AiLaserLayerOverride = 'auto' | AiLaserRole;
export type AiLaserPresetId = 'auto' | 'cut-only' | 'exact-curves';
export type AiLaserOpenAction = 'score' | 'engrave' | 'expand-slot' | 'keep-cut' | 'ignore';
export type AiLaserMergeMode = 'off' | 'same-layer' | 'all-cut';
export type AiLaserIslandMode = 'warn' | 'bridge' | 'to-score' | 'to-engrave';
export type AiLaserCurveMode = 'fit-arcs' | 'exact';
export type AiLaserOutputFormat = 'dxf-r12' | 'dxf-r2000' | 'svg';

/** An INSERT can suppress children even when their own layers are printable. */
export function skipLaserLayer(
  layer: CadDocument['layers'][number] | undefined,
  override: AiLaserLayerOverride | undefined,
  options: AiLaserOptions,
): boolean {
  if (override && override !== 'auto') return override === 'ignore';
  return layer?.printable === false || (!!layer && options.ignoreHiddenLayers && (!layer.visible || layer.frozen));
}

export interface AiLaserOptions {
  preset: AiLaserPresetId;
  ignoreHiddenLayers: boolean;
  ignoreTextAndAnnotations: boolean;
  /** When true (Cut Only preset), auto-detected SCORE / ENGRAVE layers are ignored unless manually overridden. */
  ignoreMarkLayers?: boolean;
  /** Per-layer role override (`layerName -> 'auto' | 'cut' | 'score' | 'engrave' | 'ignore'`). */
  layerRoles: Record<string, AiLaserLayerOverride>;
  /**
   * The drawing is .ai, SVG or PDF artwork: a program's default layer name (`Layer 1`, `Lag 1`) is no real name there,
   * so such a layer follows its colour without asking. In a CAD drawing (DXF, DWG, the open drawing) it is a name.
   */
  artworkLayerNames?: boolean;
  /** Join open segment chains whose endpoints are within this tolerance (mm). */
  joinToleranceMm: number;
  /** Auto-close a single open contour when its own start/end gap is <= this distance (mm). */
  closeMicroGapMm: number;
  /** How to handle remaining open paths located INSIDE a closed cut silhouette. */
  openInsideAction: AiLaserOpenAction;
  /** How to handle remaining open paths located OUTSIDE any closed cut silhouette. */
  openOutsideAction: 'keep-cut' | 'score' | 'ignore';
  /** Slot width (mm) when expanding open strokes to cut slots. */
  expandSlotWidthMm: number;
  /** Remove duplicate / overlapping identical contours so the laser never double-cuts. */
  removeDuplicates: boolean;
  /** Remove zero-length and sub-threshold micro-segments (mm) while preserving sharp corners. */
  removeMicroSegmentsMm: number;
  /** Repair self-intersecting closed cut contours via planar arrangement. */
  repairSelfIntersections: boolean;
  /** Boolean-union overlapping/crossing closed cut contours (`off` / `same-layer` / `all-cut`). */
  mergeOverlappingCuts: AiLaserMergeMode;
  /** Floating inner island (drop-out) handling (`warn` / `bridge` / `to-score` / `to-engrave`). */
  floatingIslands: AiLaserIslandMode;
  /** Retention bridge (stencil tab) width in mm when `floatingIslands === 'bridge'`. */
  bridgeWidthMm: number;
  /** Number of opposing stencil bridges per island (1 or 2). */
  bridgeCount: 1 | 2;
  /**
   * With bridges: an island that cannot reach the hole edge is bridged to a neighbouring island that is already held
   * (chains from the edge inwards). Off or missing = beta.35 behaviour (such islands stay loose and are reported).
   */
  holdInnerIslands?: boolean;
  /** `fit-arcs`: fit smooth tangent arcs within `curveToleranceMm`; `exact`: keep native NURBS splines. */
  curveMode: AiLaserCurveMode;
  /** Max chordal deviation in mm for smooth arc fitting & curve sampling (default 0.03 mm). */
  curveToleranceMm: number;
  /** Warn when two adjacent cut contours come closer than this web width (mm). */
  minWebMm: number;
  /** Warn when a closed cut hole is smaller than this dimension (mm); the standard limit when no sheet thickness is set. */
  minFeatureMm: number;
  /**
   * Sheet thickness in mm (kontrol-foer-eksport-laser-01). Holes smaller than the sheet thickness are warned about
   * (never removed). Missing or null: the thickness set on the objects (Properties → Cut list), else `minFeatureMm`.
   */
  sheetThicknessMm?: number | null;
  /** Order output ENGRAVE -> SCORE -> inner CUT holes deepest-first -> outer CUT silhouettes last. */
  insideFirstOrder: boolean;
  /** Optional target overall width in mm (null = keep exact 1:1 original size). */
  targetWidthMm: number | null;
  /** Export format (`dxf-r12` / `dxf-r2000` / `svg`). */
  outputFormat: AiLaserOutputFormat;
  // Laser-Heal (F-002) rules. Missing or 0 = off (the presets leave them off; the studio's plan sets them).
  /** Delete isolated micro-strokes / dust: a connected group of CUT/SCORE paths smaller than this (mm). */
  healDustMm?: number;
  /** Delete closed CUT holes smaller than this (mm) — they cannot be cut. */
  healMicroHoleMm?: number;
  /** Remove micro-notches up to this size (mm) on straight-edged closed CUT contours. */
  healNotchMm?: number;
  /** Blunt ultra-sharp corners (< 20°) of straight-edged closed CUT contours to a flat of this width (mm, the kerf). */
  healCornerFlatMm?: number;
  /** Move closed straight CUT slits narrower than this (mm) to SCORE as one centre line. */
  healThinSlitMm?: number;
  /**
   * Set by the Laser-Heal plan (Preview). Only then does a coincident copy of an outline count as one wall when
   * nesting depth is worked out (UX test R2); Core keeps the plain count, so it gives the same result as before.
   */
  laserHeal?: boolean;
  /**
   * Laser-Heal: how far apart the ends of loose paths may be and still be joined (mm). Default `joinToleranceMm`.
   * The plan sets it to exact contact when its gap rule is off, so unticking the rule leaves a gap open.
   */
  joinGapMm?: number;
}

export const AI_LASER_LAYER_STYLES: Record<Exclude<AiLaserRole, 'ignore'>, { name: string; color: string; aci: number }> = {
  cut: { name: 'CUT', color: '#ef4444', aci: 1 },
  score: { name: 'SCORE', color: '#3b82f6', aci: 5 },
  engrave: { name: 'ENGRAVE', color: '#22c55e', aci: 3 },
};

export interface AiLaserPresetSpec {
  id: AiLaserPresetId;
  labelEn: string;
  labelDa: string;
  descEn: string;
  descDa: string;
  options: AiLaserOptions;
}

export const AI_LASER_PRESETS: readonly AiLaserPresetSpec[] = [
  {
    id: 'auto',
    labelEn: 'Auto Cut + Score (Recommended)',
    labelDa: 'Auto Skær + Rids (Anbefalet)',
    descEn: 'Auto-closes micro-gaps, routes internal open details to SCORE, merges overlapping cuts, bridges floating islands, and fits smooth laser arcs (<= 0.03 mm).',
    descDa: 'Lukker små gab, flytter interne åbne detaljer til SCORE, samler overlappende snit, brobygger løse øer og optimerer kurver med glatte buer (<= 0,03 mm).',
    options: {
      preset: 'auto',
      ignoreHiddenLayers: true,
      ignoreTextAndAnnotations: true,
      layerRoles: {},
      joinToleranceMm: 0.15,
      closeMicroGapMm: 0.5,
      openInsideAction: 'score',
      openOutsideAction: 'score',
      expandSlotWidthMm: 1.0,
      removeDuplicates: true,
      removeMicroSegmentsMm: 0.02,
      repairSelfIntersections: true,
      mergeOverlappingCuts: 'all-cut',
      floatingIslands: 'bridge',
      bridgeWidthMm: 2.0,
      bridgeCount: 2,
      holdInnerIslands: true,
      curveMode: 'fit-arcs',
      curveToleranceMm: 0.03,
      minWebMm: 0.8,
      minFeatureMm: 1.0,
      insideFirstOrder: true,
      targetWidthMm: null,
      outputFormat: 'dxf-r12',
    },
  },
  {
    id: 'cut-only',
    labelEn: 'Cut Only (Strict Silhouette)',
    labelDa: 'Kun skæring (ren kontur)',
    descEn: 'Produces pure closed CUT contours only: ignores open internal details, merges all overlapping cuts, bridges floating islands, fits smooth R12 arcs.',
    descDa: 'Laver kun lukkede CUT-konturer: ignorerer åbne interne streger, samler alle overlappende snit, brobygger løse øer og passer glatte R12-buer.',
    options: {
      preset: 'cut-only',
      ignoreHiddenLayers: true,
      ignoreTextAndAnnotations: true,
      ignoreMarkLayers: true,
      layerRoles: {},
      joinToleranceMm: 0.2,
      closeMicroGapMm: 0.5,
      openInsideAction: 'ignore',
      openOutsideAction: 'ignore',
      expandSlotWidthMm: 1.0,
      removeDuplicates: true,
      removeMicroSegmentsMm: 0.02,
      repairSelfIntersections: true,
      mergeOverlappingCuts: 'all-cut',
      floatingIslands: 'bridge',
      bridgeWidthMm: 2.0,
      bridgeCount: 2,
      holdInnerIslands: true,
      curveMode: 'fit-arcs',
      curveToleranceMm: 0.03,
      minWebMm: 0.8,
      minFeatureMm: 1.0,
      insideFirstOrder: true,
      targetWidthMm: null,
      outputFormat: 'dxf-r12',
    },
  },
  {
    id: 'exact-curves',
    labelEn: 'Preserve Exact Curves (R2000 / SVG)',
    labelDa: 'Bevar eksakte kurver (R2000 / SVG)',
    descEn: 'Keeps native NURBS splines, circles & arcs intact, routes internal open details to SCORE, closes micro-gaps, removes duplicates & warns on overlaps/islands.',
    descDa: 'Bevarer NURBS-splines, cirkler og buer 100 % eksakt, flytter interne åbne detaljer til SCORE, lukker små gab, fjerner dubletter og advarer om overlap/øer.',
    options: {
      preset: 'exact-curves',
      ignoreHiddenLayers: true,
      ignoreTextAndAnnotations: true,
      layerRoles: {},
      joinToleranceMm: 0.15,
      closeMicroGapMm: 0.5,
      openInsideAction: 'score',
      openOutsideAction: 'score',
      expandSlotWidthMm: 1.0,
      removeDuplicates: true,
      removeMicroSegmentsMm: 0.01,
      repairSelfIntersections: false,
      mergeOverlappingCuts: 'off',
      floatingIslands: 'warn',
      bridgeWidthMm: 2.0,
      bridgeCount: 2,
      holdInnerIslands: true,
      curveMode: 'exact',
      curveToleranceMm: 0.02,
      minWebMm: 0.8,
      minFeatureMm: 1.0,
      insideFirstOrder: true,
      targetWidthMm: null,
      outputFormat: 'dxf-r2000',
    },
  },
];

export function getAiLaserPreset(id: AiLaserPresetId = 'auto'): AiLaserOptions {
  const found = AI_LASER_PRESETS.find((p) => p.id === id) ?? AI_LASER_PRESETS[0];
  return { ...found.options, layerRoles: { ...found.options.layerRoles } };
}

export interface AiLaserLayerInfo {
  name: string;
  visible: boolean;
  /** Plot is off in the source drawing, independently of visibility. */
  plotOff?: boolean;
  color: string;
  entityCount: number;
  closedCount: number;
  openCount: number;
  textCount: number;
  autoRole: AiLaserRole;
  effectiveRole: AiLaserRole;
  /**
   * No word list knows the layer's name and the user has not chosen its role: it is cut, scored or engraved only
   * because of its colour or by default, so the studio warns and offers Cut / Engrave / Leave out (ailaser-ukendt-lag-01).
   */
  unknown?: boolean;
}

/**
 * Progress of `prepareAiForLaser` (for a progress bar while it runs in a worker). `fraction` runs from 0 to 1; the
 * stencil-bridge step, the slow one on drawings with many islands, carries most of the range.
 */
export interface AiLaserProgress {
  /** Pipeline step being worked on, 1 … `steps` (the numbered steps of `prepareAiForLaser`). */
  step: number;
  steps: number;
  fraction: number;
}

/** Share of the progress bar per pipeline step (step 8, the stencil bridges, gets most of it). */
const AI_LASER_STEP_WEIGHTS = [2, 2, 2, 2, 2, 2, 2, 76, 3, 2, 3, 2];

function aiLaserProgressAt(step: number, within: number): AiLaserProgress {
  let before = 0;
  let all = 0;
  for (let i = 0; i < AI_LASER_STEP_WEIGHTS.length; i++) {
    if (i < step - 1) before += AI_LASER_STEP_WEIGHTS[i];
    all += AI_LASER_STEP_WEIGHTS[i];
  }
  const w = AI_LASER_STEP_WEIGHTS[step - 1] ?? 0;
  const f = (before + w * Math.min(1, Math.max(0, within))) / all;
  return { step, steps: AI_LASER_STEP_WEIGHTS.length, fraction: f };
}

export interface AiLaserStats {
  inputEntities: number;
  outputEntities: number;
  cutCount: number;
  scoreCount: number;
  engraveCount: number;
  ignoredCount: number;
  hiddenSkipped: number;
  openCutsBefore: number;
  openCutsAfter: number;
  joinedSegments: number;
  microGapsClosed: number;
  /** Laser-Heal: gaps between the ends of two loose paths (more than contact apart) that the run closed. 0 in Core. */
  gapsJoined: number;
  openRoutedToScore: number;
  openRoutedToEngrave: number;
  openExpandedToSlots: number;
  duplicatesRemoved: number;
  microSegmentsRemoved: number;
  selfIntersectionsBefore: number;
  selfIntersectionsAfter: number;
  selfIntersectionsRepaired: number;
  crossingsBefore: number;
  crossingsAfter: number;
  mergedOverlapGroups: number;
  floatingIslandsBefore: number;
  floatingIslandsAfter: number;
  islandsBridged: number;
  islandsMovedToMark: number;
  arcsFitted: number;
  verticesBefore: number;
  verticesAfter: number;
  thinWebsCount: number;
  tinyFeaturesCount: number;
  /** Laser-Heal: paths deleted as micro-strokes / dust. */
  dustRemoved: number;
  /** Laser-Heal: closed holes deleted as too small to cut (incl. anything inside them). */
  microHolesRemoved: number;
  /** Laser-Heal: micro-notches flattened. */
  notchesRemoved: number;
  /** Laser-Heal: ultra-sharp corners blunted. */
  cornersBlunted: number;
  /** Laser-Heal: thin slits moved to SCORE as a centre line. */
  slitsToScore: number;
  /** Laser-Heal: source paths whose arc fit reduced the node count (engine-made bridge loops excluded). */
  curvesSimplified: number;
  /** Holes (closed inner cut contours) smaller than `holeLimitMm`. They are kept and cut; this is a warning. */
  smallHolesCount: number;
  /** Their sizes in mm (diameter for a round hole, largest width otherwise), smallest first, each once. */
  smallHoleSizesMm: number[];
  /** The hole limit used: the sheet thickness, or the standard limit (`minFeatureMm`) when none is set. */
  holeLimitMm: number;
  holeLimitFrom: 'thickness' | 'standard';
  widthMm: number;
  heightMm: number;
  scaleApplied: number;
}

export interface AiLaserPreviewPath {
  d: string;
  role: AiLaserRole;
  /** Highlight problem tags on `before` preview (e.g. `island`, `crossing`). */
  tag?: 'island' | 'crossing' | 'bridge';
  /** `after` only: what the pipeline changed on this output path (drives the "Show changes" overlay). */
  chg?: AiLaserChangeKind;
  /** `after` only: curves on this path were refitted as smooth tangent arcs. */
  smooth?: true;
}

/**
 * Change categories shown by the "Show changes" overlay. Order = legend order; each has its own colour,
 * dash pattern and marker shape so it never relies on red-vs-green alone.
 */
export const AI_LASER_CHANGE_KINDS = ['removed', 'closed', 'relayered', 'repaired', 'bridge', 'smoothed', 'warning'] as const;
export type AiLaserChangeKind = (typeof AI_LASER_CHANGE_KINDS)[number];

/** Finer reason inside a change kind (used to link a summary line to exactly its own spots). */
export type AiLaserChangeSub =
  | 'duplicate'
  | 'ignored'
  | 'gap'
  /** Laser-Heal: a gap between the ends of two loose paths, closed when they were joined. */
  | 'gap-join'
  | 'join'
  | 'open-in-score'
  | 'open-out-score'
  | 'open-in-engrave'
  | 'open-out-engrave'
  | 'island-score'
  | 'island-engrave'
  | 'slot'
  | 'self-x'
  | 'merge'
  | 'bridge'
  | 'arcs'
  | 'open'
  | 'crossing'
  | 'island'
  | 'self-x-left'
  | 'thin-web'
  | 'narrow-bridge'
  | 'tiny'
  // Laser-Heal (F-002)
  | 'dust'
  | 'micro-hole'
  | 'notch'
  | 'corner'
  | 'slit'
  /** Smoothed path whose arc fit really reduced its node count (Laser-Heal "over-detailed curve"). */
  | 'simplified'
  | 'engraving-cut'
  | 'small-hole';

/** One located change (in output mm coordinates, Y up). Computed once per processing run. */
export interface AiLaserChange {
  kind: AiLaserChangeKind;
  sub: AiLaserChangeSub;
  /** Marker anchor. */
  at: Point2D;
  /** Region to zoom to. */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Geometry that no longer exists in the output (removed paths), as an SVG path `d`. */
  d?: string;
}

/** Links one human-readable note (same index in `AiLaserResult.notes`) to the spots it describes. */
export interface AiLaserNoteLink {
  kind: AiLaserChangeKind;
  subs: AiLaserChangeSub[];
}

/**
 * Max located items kept per change kind AND reason (`sub`), so one busy reason (e.g. hundreds of micro-gaps)
 * never crowds out another summary line of the same kind. Counts stay exact — bounds memory on huge .ai files.
 */
export const AI_LASER_MAX_CHANGES_PER_SUB = 400;
/** Max removed-path outlines kept for drawing. */
export const AI_LASER_MAX_REMOVED_PATHS = 250;
/** Total size budget (characters of SVG path data) for removed-path outlines; past it only the marker is kept. */
export const AI_LASER_MAX_REMOVED_D_CHARS = 400_000;

export interface AiLaserPreview {
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  cutBBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Bounds of all final exported entities (CUT + SCORE + ENGRAVE), excluding ignored/hidden before-geometry. */
  outputBBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  before: AiLaserPreviewPath[];
  after: AiLaserPreviewPath[];
  beforeOpenEnds: Point2D[];
  afterOpenEnds: Point2D[];
  crossingPoints: Point2D[];
  thinWebPoints: Point2D[];
  bridgePoints: Point2D[];
  /** Located changes for the "Show changes" overlay (capped per kind + reason, see `changeCounts` for exact totals). */
  changes: AiLaserChange[];
  /** Exact number of changes per kind (not capped). */
  changeCounts: Record<AiLaserChangeKind, number>;
  /** `kind:sub` keys whose located items were capped (more spots exist than `changes` holds). */
  cappedChanges: string[];
}

export interface AiLaserResult {
  units: CadUnit;
  options: AiLaserOptions;
  layers: AiLaserLayerInfo[];
  cutEntities: CadEntity[];
  scoreEntities: CadEntity[];
  engraveEntities: CadEntity[];
  /** All output entities in optimized laser cut order (ENGRAVE -> SCORE -> inner CUT -> outer CUT). */
  allEntities: CadEntity[];
  stats: AiLaserStats;
  warnings: string[];
  notes: string[];
  /** Same length as `notes`: which change spots each note describes (`null` = no location, e.g. scaling). */
  noteLinks: Array<AiLaserNoteLink | null>;
  /** Separately checked from CUT/CUT crossings, whenever engraving and closed cuts are present, including Laser Studio without a repair plan. */
  engravingCheck?: 'clear' | 'risk' | 'unchecked';
  /** First confirmed conflict, for the existing Show action. */
  engravingSpot?: AiLaserChange;
  ready: boolean;
  /** Index in `notes` of the "scaled to target width" note (lets the target-width check correct it). */
  scaleNoteIdx?: number;
  preview: AiLaserPreview;
}

// ---------------------------------------------------------------------------------------------
// Geometry Primitives & Helpers
// ---------------------------------------------------------------------------------------------

const TWO_PI = Math.PI * 2;
type BBox = { minX: number; minY: number; maxX: number; maxY: number };

const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
const samePt = (a: Point2D, b: Point2D, eps = 1e-5) => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

function unitToMmFactor(units: CadUnit): number {
  switch (units) {
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    default:
      return 1;
  }
}

function bboxOfPts(pts: readonly Point2D[]): BBox | null {
  if (pts.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function unionBBox(a: BBox | null, b: BBox | null): BBox | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function bboxesOverlap(a: BBox, b: BBox, pad = 0): boolean {
  return a.maxX + pad >= b.minX && b.maxX + pad >= a.minX && a.maxY + pad >= b.minY && b.maxY + pad >= a.minY;
}

function arcCcw(a: ArcEntity): { s: number; sweep: number } {
  const s0 = a.clockwise ? a.endAngle : a.startAngle;
  const e0 = a.clockwise ? a.startAngle : a.endAngle;
  let sweep = (e0 - s0) % TWO_PI;
  if (sweep <= 1e-12) sweep += TWO_PI;
  return { s: s0, sweep };
}

function isArcFullCircle(a: ArcEntity): boolean {
  const { sweep } = arcCcw(a);
  const rem = TWO_PI - sweep;
  if (rem <= 1e-9) return true;
  // Treat a native ARC as closed ONLY when its physical endpoint gap is negligible (< 1e-4 mm)
  return rem * Math.max(a.radius, 1) < 1e-4;
}

function ellipseCcwSweep(e: Extract<CadEntity, { type: 'ellipse' }>): number {
  if (e.startAngle === undefined || e.endAngle === undefined) return TWO_PI;
  const rawDiff = Math.abs(e.endAngle - e.startAngle);
  if (rawDiff < 1e-12 || rawDiff >= TWO_PI - 1e-12) return TWO_PI;
  let sweep = (e.endAngle - e.startAngle) % TWO_PI;
  if (sweep <= 1e-12) sweep += TWO_PI;
  return sweep;
}

function isEllipseFullCircle(e: Extract<CadEntity, { type: 'ellipse' }>): boolean {
  const sweep = ellipseCcwSweep(e);
  const rem = TWO_PI - sweep;
  if (rem <= 1e-9) return true;
  return rem * Math.max(e.rx, e.ry, 1) < 1e-4;
}

/**
 * Adaptive error-bounded sampling of a weighted/rational (or huge) NURBS CV spline via homogeneous Cox–de Boor.
 * Subdivides parameter spans wherever true curve deviation exceeds `tolMm * 0.45` or parameter velocity
 * spikes sharply (e.g. high rational weights like `[1, 100, 100, 1]`), scaling the point budget with active
 * knot spans and returning `truncated: true` if any span exceeds the error bound at budget exhaustion.
 */
function sampleNurbsAdaptive(e: SplineEntity, tolMm: number): { pts: Point2D[]; truncated: boolean } {
  const controlPoints = e.points;
  const n = controlPoints.length;
  if (n < 2) return { pts: controlPoints.map((p) => ({ x: p.x, y: p.y })), truncated: false };
  const p = Math.max(1, Math.min(Math.round(e.degree ?? 3), n - 1));
  const hasKnots = Boolean(e.knots && e.knots.length >= n + p + 1);
  let ptsIn = controlPoints;
  let W: number[] = [];
  for (let i = 0; i < n; i++) {
    const wi = e.weights && i < e.weights.length ? e.weights[i] : 1;
    W.push(Number.isFinite(wi) && wi > 1e-12 ? wi : 1);
  }
  let K: number[];
  let m = n;
  if (hasKnots && e.knots) {
    K = e.knots.slice(0, n + p + 1);
  } else if (e.closed && n >= 3) {
    let baseCount = n;
    if (dist(controlPoints[0], controlPoints[n - 1]) < 1e-9) baseCount = n - 1;
    const basePts = controlPoints.slice(0, baseCount);
    const baseW = W.slice(0, baseCount);
    const pClosed = Math.max(1, Math.min(p, baseCount - 1));
    ptsIn = [...basePts, ...basePts.slice(0, pClosed)];
    W = [...baseW, ...baseW.slice(0, pClosed)];
    m = ptsIn.length;
    K = [];
    for (let i = 0; i <= m + pClosed; i++) K.push(i);
  } else {
    K = [];
    const interior = n - p;
    for (let i = 0; i <= p; i++) K.push(0);
    for (let i = 1; i < interior; i++) K.push(i);
    for (let i = 0; i <= p; i++) K.push(Math.max(1, interior));
  }

  const degEff = Math.min(p, Math.max(1, K.length - m - 1));
  const evalHomog = (span: number, u: number): Point2D => {
    let spanMaxW = 0;
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      if (W[idx] > spanMaxW) spanMaxW = W[idx];
    }
    const invSpanMaxW = spanMaxW > 0 ? 1 / spanMaxW : 1;
    const hx: number[] = [];
    const hy: number[] = [];
    const hw: number[] = [];
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      const w = W[idx] * invSpanMaxW;
      hx.push(ptsIn[idx].x * w);
      hy.push(ptsIn[idx].y * w);
      hw.push(w);
    }
    for (let r = 1; r <= degEff; r++) {
      for (let j = degEff; j >= r; j--) {
        const left = K[j + span - degEff];
        const right = K[j + 1 + span - r];
        const denom = right - left;
        const alpha = Math.abs(denom) > 1e-15 ? (u - left) / denom : 0;
        const oma = 1 - alpha;
        hx[j] = hx[j - 1] * oma + hx[j] * alpha;
        hy[j] = hy[j - 1] * oma + hy[j] * alpha;
        hw[j] = hw[j - 1] * oma + hw[j] * alpha;
      }
    }
    const fw = Math.abs(hw[degEff]) > 1e-15 ? hw[degEff] : 1;
    return { x: hx[degEff] / fw, y: hy[degEff] / fw };
  };

  let activeSpans = 0;
  for (let span = degEff; span < m; span++) {
    if (K[span + 1] > K[span] + 1e-12) activeSpans++;
  }
  const targetErr = Math.max(1e-4, tolMm * 0.45);
  const maxPts = Math.min(65_536, Math.max(4096, activeSpans * 512));
  const out: Point2D[] = [];
  let started = false;
  let truncated = false;

  const subdivide = (span: number, uA: number, pA: Point2D, uB: number, pB: Point2D, depth: number) => {
    const uM = (uA + uB) * 0.5;
    const pM = evalHomog(span, uM);
    const uQ1 = uA + (uB - uA) * 0.25;
    const pQ1 = evalHomog(span, uQ1);
    const uQ3 = uA + (uB - uA) * 0.75;
    const pQ3 = evalHomog(span, uQ3);
    const err = Math.max(
      pointToSegDist(pM, pA, pB).d,
      pointToSegDist(pQ1, pA, pB).d,
      pointToSegDist(pQ3, pA, pB).d,
    );
    const chord = dist(pA, pB);
    const d1 = dist(pA, pM);
    const d2 = dist(pM, pB);
    const speedSpike = chord > Math.max(targetErr * 4, 0.5) && Math.max(d1, d2) > 3.5 * Math.max(Math.min(d1, d2), 1e-6);
    if (err > targetErr || speedSpike) {
      if (out.length >= maxPts || depth >= 18 || uB - uA <= 1e-12) {
        if (err > targetErr) truncated = true;
        out.push(pB);
        return;
      }
      subdivide(span, uA, pA, uM, pM, depth + 1);
      subdivide(span, uM, pM, uB, pB, depth + 1);
    } else {
      out.push(pB);
    }
  };

  for (let span = degEff; span < m; span++) {
    const u0 = K[span];
    const u1 = K[span + 1];
    if (!(u1 > u0 + 1e-12)) continue;
    const seedSegs = 8;
    let prevU = u0;
    let prevP = evalHomog(span, u0);
    if (!started) {
      out.push(prevP);
      started = true;
    }
    for (let s = 1; s <= seedSegs; s++) {
      const nextU = s === seedSegs ? u1 : u0 + ((u1 - u0) * s) / seedSegs;
      const nextP = evalHomog(span, nextU);
      subdivide(span, prevU, prevP, nextU, nextP, 0);
      prevU = nextU;
      prevP = nextP;
    }
  }
  return { pts: out, truncated };
}

/**
 * Per-span error-bounded sampler for unweighted CV B-splines (`mode: 'cv'`).
 * Sizes each knot span independently from its own control polygon (eliminating `diag / spans`
 * underestimation on compound paths mixing huge curves with tiny spans), emits 1 segment for
 * flat straight spans, keeps uniform per-span spacing for compact smooth bi-arc fitting, and
 * adaptively refines any chord exceeding `tolMm * 0.45` (setting `truncated: true` if budget hits).
 */
function sampleCvSplinePerSpan(e: SplineEntity, tolMm: number): { pts: Point2D[]; truncated: boolean } {
  const controlPoints = e.points;
  const n = controlPoints.length;
  if (n < 2) return { pts: controlPoints.map((p) => ({ x: p.x, y: p.y })), truncated: false };
  const p = Math.max(1, Math.min(Math.round(e.degree ?? 3), n - 1));
  const hasKnots = Boolean(e.knots && e.knots.length >= n + p + 1);
  let ptsIn = controlPoints;
  let K: number[];
  let m = n;
  if (hasKnots && e.knots) {
    K = e.knots.slice(0, n + p + 1);
  } else if (e.closed && n >= 3) {
    let baseCount = n;
    if (dist(controlPoints[0], controlPoints[n - 1]) < 1e-9) baseCount = n - 1;
    const basePts = controlPoints.slice(0, baseCount);
    const pClosed = Math.max(1, Math.min(p, baseCount - 1));
    ptsIn = [...basePts, ...basePts.slice(0, pClosed)];
    m = ptsIn.length;
    K = [];
    for (let i = 0; i <= m + pClosed; i++) K.push(i);
  } else {
    K = [];
    const interior = n - p;
    for (let i = 0; i <= p; i++) K.push(0);
    for (let i = 1; i < interior; i++) K.push(i);
    for (let i = 0; i <= p; i++) K.push(Math.max(1, interior));
  }

  const degEff = Math.min(p, Math.max(1, K.length - m - 1));
  const dxBuf = new Float64Array(degEff + 1);
  const dyBuf = new Float64Array(degEff + 1);
  const evalBspline = (span: number, u: number): Point2D => {
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      dxBuf[j] = ptsIn[idx].x;
      dyBuf[j] = ptsIn[idx].y;
    }
    for (let r = 1; r <= degEff; r++) {
      for (let j = degEff; j >= r; j--) {
        const left = K[j + span - degEff];
        const right = K[j + 1 + span - r];
        const denom = right - left;
        const alpha = Math.abs(denom) > 1e-15 ? (u - left) / denom : 0;
        const oma = 1 - alpha;
        dxBuf[j] = dxBuf[j - 1] * oma + dxBuf[j] * alpha;
        dyBuf[j] = dyBuf[j - 1] * oma + dyBuf[j] * alpha;
      }
    }
    return { x: dxBuf[degEff], y: dyBuf[degEff] };
  };

  let activeSpans = 0;
  for (let span = degEff; span < m; span++) {
    if (K[span + 1] > K[span] + 1e-12) activeSpans++;
  }
  const targetErr = Math.max(1e-4, tolMm * 0.45);
  const baseSteps = tolMm <= 0.02 ? 16 : tolMm <= 0.05 ? 12 : 8;
  const maxPts = Math.min(65_536, Math.max(4096, activeSpans * 512));
  const out: Point2D[] = [];
  let started = false;
  let truncated = false;

  const emitChord = (span: number, uA: number, pA: Point2D, uB: number, pB: Point2D, depth: number) => {
    const uM = (uA + uB) * 0.5;
    const pM = evalBspline(span, uM);
    const uQ1 = uA + (uB - uA) * 0.25;
    const pQ1 = evalBspline(span, uQ1);
    const uQ3 = uA + (uB - uA) * 0.75;
    const pQ3 = evalBspline(span, uQ3);
    const err = Math.max(
      pointToSegDist(pM, pA, pB).d,
      pointToSegDist(pQ1, pA, pB).d,
      pointToSegDist(pQ3, pA, pB).d,
    );
    if (err > targetErr) {
      if (out.length >= maxPts || depth >= 18 || uB - uA <= 1e-12) {
        truncated = true;
        out.push(pB);
        return;
      }
      emitChord(span, uA, pA, uM, pM, depth + 1);
      emitChord(span, uM, pM, uB, pB, depth + 1);
    } else {
      out.push(pB);
    }
  };

  for (let span = degEff; span < m; span++) {
    const u0 = K[span];
    const u1 = K[span + 1];
    if (!(u1 > u0 + 1e-12)) continue;
    const p0 = evalBspline(span, u0);
    const p1 = evalBspline(span, u1);
    if (!started) {
      out.push(p0);
      started = true;
    }

    // Measure this span's own control polygon flatness and second-difference bound
    let maxSecDiff = 0;
    let spanFlatErr = 0;
    const cFirst = ptsIn[Math.max(0, Math.min(m - 1, span - degEff))];
    const cLast = ptsIn[Math.max(0, Math.min(m - 1, span))];
    for (let j = 1; j < degEff; j++) {
      const prev = ptsIn[Math.max(0, Math.min(m - 1, j - 1 + span - degEff))];
      const cur = ptsIn[Math.max(0, Math.min(m - 1, j + span - degEff))];
      const next = ptsIn[Math.max(0, Math.min(m - 1, j + 1 + span - degEff))];
      const sdx = prev.x - 2 * cur.x + next.x;
      const sdy = prev.y - 2 * cur.y + next.y;
      const sd = Math.hypot(sdx, sdy);
      if (sd > maxSecDiff) maxSecDiff = sd;
      const fErr = pointToSegDist(cur, cFirst, cLast).d;
      if (fErr > spanFlatErr) spanFlatErr = fErr;
    }

    // Monotonic flat/straight span shortcut: 1 segment instead of wasting points on straight spans
    if (degEff === 1 || spanFlatErr <= Math.min(targetErr * 0.25, 1e-4)) {
      const pM = evalBspline(span, (u0 + u1) * 0.5);
      const pQ1 = evalBspline(span, u0 + (u1 - u0) * 0.25);
      const pQ3 = evalBspline(span, u0 + (u1 - u0) * 0.75);
      const flatChordErr = Math.max(
        pointToSegDist(pM, p0, p1).d,
        pointToSegDist(pQ1, p0, p1).d,
        pointToSegDist(pQ3, p0, p1).d,
      );
      const polyPath = dist(p0, pQ1) + dist(pQ1, pM) + dist(pM, pQ3) + dist(pQ3, p1);
      if (flatChordErr <= targetErr * 0.25 && polyPath <= dist(p0, p1) + targetErr * 0.25) {
        out.push(p1);
        continue;
      }
    }

    const secBound = degEff >= 2 ? ((degEff * (degEff - 1)) / 8) * maxSecDiff : 0;
    const nFromSec = secBound > 0 ? Math.ceil(Math.sqrt(secBound / targetErr)) : 0;
    const nSpan = Math.min(1024, Math.max(baseSteps, nFromSec));

    let prevU = u0;
    let prevP = p0;
    for (let s = 1; s <= nSpan; s++) {
      const nextU = s === nSpan ? u1 : u0 + ((u1 - u0) * s) / nSpan;
      const nextP = s === nSpan ? p1 : evalBspline(span, nextU);
      emitChord(span, prevU, prevP, nextU, nextP, 0);
      prevU = nextU;
      prevP = nextP;
    }
  }
  return { pts: out, truncated };
}

/**
 * Per-span error-bounded sampler for centripetal Catmull-Rom fit splines (`mode: 'fit'`).
 * Matches `sampleSpline` identically while sizing each span from its own length & curvature.
 */
function sampleFitSplinePerSpan(e: SplineEntity, tolMm: number): { pts: Point2D[]; truncated: boolean } {
  const points = e.points;
  const n = points.length;
  if (n < 2) return { pts: points.map((p) => ({ x: p.x, y: p.y })), truncated: false };
  if (n === 2) return { pts: [{ x: points[0].x, y: points[0].y }, { x: points[1].x, y: points[1].y }], truncated: false };

  const closed = Boolean(e.closed);
  const totalSpans = closed ? n : n - 1;
  const alpha = 0.5;
  const targetErr = Math.max(1e-4, tolMm * 0.45);
  const baseSteps = tolMm <= 0.02 ? 16 : tolMm <= 0.05 ? 12 : 8;
  const maxPts = Math.min(65_536, Math.max(4096, totalSpans * 512));

  const getP = (idx: number): Point2D => {
    if (closed) return points[((idx % n) + n) % n];
    if (idx < 0) return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    if (idx >= n) return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    return points[idx];
  };

  const interpCR = (a: Point2D, b: Point2D, ta: number, tb: number, t: number): Point2D => {
    const denom = tb - ta;
    if (Math.abs(denom) < 1e-12) return a;
    const u = (t - ta) / denom;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  };

  const out: Point2D[] = [{ x: points[0].x, y: points[0].y }];
  let truncated = false;

  for (let i = 0; i < totalSpans; i++) {
    const p0 = getP(i - 1);
    const p1 = getP(i);
    const p2 = getP(i + 1);
    const p3 = getP(i + 2);

    const d01 = Math.max(dist(p0, p1), 1e-4);
    const d12 = Math.max(dist(p1, p2), 1e-4);
    const d23 = Math.max(dist(p2, p3), 1e-4);

    const t0 = 0;
    const t1 = t0 + Math.pow(d01, alpha);
    const t2 = t1 + Math.pow(d12, alpha);
    const t3 = t2 + Math.pow(d23, alpha);

    const evalFit = (t: number): Point2D => {
      const A1 = interpCR(p0, p1, t0, t1, t);
      const A2 = interpCR(p1, p2, t1, t2, t);
      const A3 = interpCR(p2, p3, t2, t3, t);
      const B1 = interpCR(A1, A2, t0, t2, t);
      const B2 = interpCR(A2, A3, t1, t3, t);
      return interpCR(B1, B2, t1, t2, t);
    };

    const emitChord = (tA: number, ptA: Point2D, tB: number, ptB: Point2D, depth: number) => {
      const tM = (tA + tB) * 0.5;
      const ptM = evalFit(tM);
      const tQ1 = tA + (tB - tA) * 0.25;
      const ptQ1 = evalFit(tQ1);
      const tQ3 = tA + (tB - tA) * 0.75;
      const ptQ3 = evalFit(tQ3);
      const err = Math.max(
        pointToSegDist(ptM, ptA, ptB).d,
        pointToSegDist(ptQ1, ptA, ptB).d,
        pointToSegDist(ptQ3, ptA, ptB).d,
      );
      if (err > targetErr) {
        if (out.length >= maxPts || depth >= 18 || tB - tA <= 1e-12) {
          truncated = true;
          out.push(ptB);
          return;
        }
        emitChord(tA, ptA, tM, ptM, depth + 1);
        emitChord(tM, ptM, tB, ptB, depth + 1);
      } else {
        out.push(ptB);
      }
    };

    const nSpan = Math.min(512, Math.max(baseSteps, Math.ceil(Math.sqrt(d12 / Math.max(tolMm, 0.002)) * 2.5)));
    let prevT = t1;
    let prevP = { x: p1.x, y: p1.y };
    for (let s = 1; s <= nSpan; s++) {
      const nextT = s === nSpan ? t2 : t1 + ((t2 - t1) * s) / nSpan;
      const nextP = s === nSpan ? { x: p2.x, y: p2.y } : evalFit(nextT);
      emitChord(prevT, prevP, nextT, nextP, 0);
      prevT = nextT;
      prevP = nextP;
    }
  }
  return { pts: out, truncated };
}

function bulgeArcPoints(p1: Point2D, p2: Point2D, bulge: number, tolMm: number): Point2D[] {
  const chord = dist(p1, p2);
  if (!bulge || chord < 1e-9) return [p1, p2];
  const theta = 4 * Math.atan(bulge);
  const absTheta = Math.abs(theta);
  const sinHalf = Math.sin(absTheta * 0.5);
  if (sinHalf < 1e-9) return [p1, p2];
  const r = chord / (2 * sinHalf);
  const midX = (p1.x + p2.x) * 0.5;
  const midY = (p1.y + p2.y) * 0.5;
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  const apothem = (chord * 0.5) * ((1 - bulge * bulge) / (2 * bulge));
  const cx = midX - dy * apothem;
  const cy = midY + dx * apothem;
  const a0 = Math.atan2(p1.y - cy, p1.x - cx);
  // Chordal error <= tolMm -> step angle <= 2 * acos(1 - tol/r)
  const ratio = Math.min(0.5, Math.max(1e-7, tolMm / Math.max(r, tolMm * 2)));
  const maxStep = Math.max(0.002, 2 * Math.acos(1 - ratio));
  const n = Math.min(1024, Math.max(4, Math.ceil(absTheta / maxStep)));
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) {
    const ang = a0 + (theta * i) / n;
    pts.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
  }
  pts[0] = p1;
  pts[n] = p2;
  return pts;
}

function sampleEntityPoints(
  e: CadEntity,
  tolMm = 0.05,
): { pts: Point2D[]; closed: boolean; truncated?: boolean } {
  switch (e.type) {
    case 'line':
      return { pts: [e.p1, e.p2], closed: false };
    case 'circle': {
      const r = Math.max(1e-6, e.radius);
      const ratio = Math.min(0.5, Math.max(1e-7, tolMm / Math.max(r, tolMm * 2)));
      const step = Math.max(0.002, 2 * Math.acos(1 - ratio));
      const n = Math.min(2048, Math.max(24, Math.ceil(TWO_PI / step)));
      const pts: Point2D[] = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TWO_PI;
        pts.push({ x: e.center.x + r * Math.cos(a), y: e.center.y + r * Math.sin(a) });
      }
      return { pts, closed: true };
    }
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      const r = Math.max(1e-6, e.radius);
      const ratio = Math.min(0.5, Math.max(1e-7, tolMm / Math.max(r, tolMm * 2)));
      const step = Math.max(0.002, 2 * Math.acos(1 - ratio));
      const n = Math.min(2048, Math.max(6, Math.ceil(sweep / step)));
      const pts: Point2D[] = [];
      for (let i = 0; i <= n; i++) {
        const a = s + (sweep * i) / n;
        pts.push({ x: e.center.x + r * Math.cos(a), y: e.center.y + r * Math.sin(a) });
      }
      const isFull = isArcFullCircle(e);
      if (isFull && pts.length > 2) pts.pop();
      return { pts, closed: isFull };
    }
    case 'polyline': {
      const v = e.vertices;
      if (v.length === 0) return { pts: [], closed: false };
      const pts: Point2D[] = [];
      const segs = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a.bulge && Math.abs(a.bulge) > 1e-6) {
          const arcPts = bulgeArcPoints(a, b, a.bulge, tolMm);
          for (let k = 0; k < arcPts.length - 1; k++) pts.push(arcPts[k]);
        } else {
          pts.push({ x: a.x, y: a.y });
        }
      }
      if (!e.closed && v.length > 0) {
        pts.push({ x: v[v.length - 1].x, y: v[v.length - 1].y });
      }
      return { pts, closed: Boolean(e.closed) && pts.length >= 3 };
    }
    case 'ellipse': {
      const maxR = Math.max(e.rx, e.ry, 1);
      const sweep = ellipseCcwSweep(e);
      const ratio = Math.min(0.5, Math.max(1e-9, tolMm / Math.max(maxR, tolMm * 2)));
      const dTheta = Math.max(1e-5, 2 * Math.acos(1 - ratio));
      const MAX_ELLIPSE_STEPS = 16_384;
      const reqSteps = Math.max(32, Math.ceil(sweep / dTheta));
      const truncated = reqSteps > MAX_ELLIPSE_STEPS;
      const steps = Math.min(MAX_ELLIPSE_STEPS, reqSteps);
      const pts = getCachedEllipsePoints(e, steps).map((p) => ({ x: p.x, y: p.y }));
      const closed = isEllipseFullCircle(e);
      if (closed && pts.length > 3 && samePt(pts[0], pts[pts.length - 1], 1e-6)) pts.pop();
      return { pts, closed, truncated };
    }
    case 'spline': {
      if (e.points.length < 2) return { pts: [], closed: false };
      const hasNonUnitWeights = Boolean(
        e.mode === 'cv' &&
          e.weights &&
          e.weights.length >= e.points.length &&
          e.weights.some((w) => Number.isFinite(w) && w > 1e-12 && Math.abs(w - 1) > 1e-6),
      );
      const res = hasNonUnitWeights
        ? sampleNurbsAdaptive(e, tolMm)
        : e.mode === 'cv'
          ? sampleCvSplinePerSpan(e, tolMm)
          : sampleFitSplinePerSpan(e, tolMm);
      const pts = res.pts;
      const closed = Boolean(e.closed) || (pts.length >= 3 && samePt(pts[0], pts[pts.length - 1], 1e-3));
      if (closed && pts.length > 3 && samePt(pts[0], pts[pts.length - 1], 1e-3)) pts.pop();
      return { pts, closed, truncated: res.truncated };
    }
    default:
      return { pts: [], closed: false };
  }
}

function isEntityClosed(e: CadEntity): boolean {
  if (e.type === 'circle') return true;
  if (e.type === 'arc') return isArcFullCircle(e);
  if (e.type === 'polyline') {
    if (!e.closed) return false;
    if (e.vertices.length >= 3) return true;
    return e.vertices.length === 2 && e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
  }
  if (e.type === 'spline') {
    if (e.closed) return true;
    if (e.mode === 'cv') {
      const pts = getCachedSplinePoints(e, 16);
      return pts.length >= 3 && samePt(pts[0], pts[pts.length - 1], 1e-3);
    }
    return e.points.length >= 3 && samePt(e.points[0], e.points[e.points.length - 1], 1e-3);
  }
  if (e.type === 'ellipse') {
    return isEllipseFullCircle(e);
  }
  return false;
}

function countEntityVertices(e: CadEntity): number {
  if (e.type === 'line') return 2;
  if (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse') return 1;
  if (e.type === 'polyline') return e.vertices.length;
  if (e.type === 'spline') return e.points.length;
  return 0;
}

function entityEndpoints(e: CadEntity): { start: Point2D; end: Point2D } | null {
  if (e.type === 'line') return { start: e.p1, end: e.p2 };
  if (e.type === 'arc') {
    if (isArcFullCircle(e)) return null;
    const { s, sweep } = arcCcw(e);
    return {
      start: { x: e.center.x + e.radius * Math.cos(s), y: e.center.y + e.radius * Math.sin(s) },
      end: { x: e.center.x + e.radius * Math.cos(s + sweep), y: e.center.y + e.radius * Math.sin(s + sweep) },
    };
  }
  if (e.type === 'ellipse' && !isEntityClosed(e)) {
    const rot = e.rotation ?? 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const ptAt = (t: number): Point2D => {
      const lx = e.rx * Math.cos(t);
      const ly = e.ry * Math.sin(t);
      return {
        x: e.center.x + lx * cosR - ly * sinR,
        y: e.center.y + lx * sinR + ly * cosR,
      };
    };
    return { start: ptAt(e.startAngle ?? 0), end: ptAt(e.endAngle ?? TWO_PI) };
  }
  if (e.type === 'polyline' && !isEntityClosed(e) && e.vertices.length >= 2) {
    return {
      start: { x: e.vertices[0].x, y: e.vertices[0].y },
      end: { x: e.vertices[e.vertices.length - 1].x, y: e.vertices[e.vertices.length - 1].y },
    };
  }
  if (e.type === 'spline' && !e.closed && e.points.length >= 2) {
    if (e.mode === 'cv') {
      const pts = getCachedSplinePoints(e, 16);
      if (pts.length >= 2) {
        return {
          start: { x: pts[0].x, y: pts[0].y },
          end: { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y },
        };
      }
    }
    return { start: e.points[0], end: e.points[e.points.length - 1] };
  }
  return null;
}

// Error-free IEEE-754 double-double helpers (Knuth TwoDiff + Dekker-Veltkamp TwoProd) for exact 2D orientation
const DD_SPLIT = 134217729; // 2^27 + 1
function twoDiff(a: number, b: number): [number, number] {
  const s = a - b;
  const v = s - a;
  const e = (a - (s - v)) - (b + v);
  return [s, e];
}
function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  const ca = DD_SPLIT * a;
  const aHi = ca - (ca - a);
  const aLo = a - aHi;
  const cb = DD_SPLIT * b;
  const bHi = cb - (cb - b);
  const bLo = b - bHi;
  const e = ((aHi * bHi - p) + aHi * bLo + aLo * bHi) + aLo * bLo;
  return [p, e];
}
function orient2dSignExact(a: Point2D, b: Point2D, c: Point2D): -1 | 0 | 1 {
  const [dx1, dx1e] = twoDiff(b.x, a.x);
  const [dy1, dy1e] = twoDiff(b.y, a.y);
  const [dx2, dx2e] = twoDiff(c.x, a.x);
  const [dy2, dy2e] = twoDiff(c.y, a.y);
  const detLeft = dx1 * dy2;
  const detRight = dy1 * dx2;
  const det = detLeft - detRight;
  const errBound =
    (Math.abs(detLeft) + Math.abs(detRight)) * 3.3306690738754716e-16 +
    Math.abs(dx1e * dy2) + Math.abs(dx1 * dy2e) + Math.abs(dy1e * dx2) + Math.abs(dy1 * dx2e);
  if (det > errBound) return 1;
  if (det < -errBound) return -1;
  const [p1, e1] = twoProd(dx1, dy2);
  const [p2, e2] = twoProd(dy1, dx2);
  const [dHi, dLo] = twoDiff(p1, p2);
  const corr =
    dLo +
    (e1 - e2) +
    (dx1 * dy2e + dx1e * dy2 + dx1e * dy2e) -
    (dy1 * dx2e + dy1e * dx2 + dy1e * dx2e);
  const total = dHi + corr;
  if (total > 0) return 1;
  if (total < 0) return -1;
  return 0;
}

function segIntersectPoint(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
  exactStoredCoords = false,
): Point2D | null {
  const dx1 = b.x - a.x;
  const dy1 = b.y - a.y;
  const dx2 = d.x - c.x;
  const dy2 = d.y - c.y;
  const len1Sq = dx1 * dx1 + dy1 * dy1;
  const len2Sq = dx2 * dx2 + dy2 * dy2;
  if (len1Sq < 1e-18 || len2Sq < 1e-18) return null;
  const denom = dx1 * dy2 - dy1 * dx2;
  if (exactStoredCoords) {
    // Exact orientation on stored float64 coordinates (zero coordScale attenuation even at X = 1e11+!)
    // paired with coordinate-independent interior parameter & 1-picometer straddle guards so post-boolean
    // grazing vertex touches (t ~ 1e-14) never trigger false self-intersections!
    const o1 = orient2dSignExact(a, b, c);
    const o2 = orient2dSignExact(a, b, d);
    if (o1 === 0 || o2 === 0 || o1 === o2) return null;
    const o3 = orient2dSignExact(c, d, a);
    const o4 = orient2dSignExact(c, d, b);
    if (o3 === 0 || o4 === 0 || o3 === o4) return null;
    const len1 = Math.sqrt(len1Sq);
    const len2 = Math.sqrt(len2Sq);
    // Exact orientation already proved segments are strictly non-parallel (denom !== 0); use double-double
    // difference if float64 cancellation makes `denom` tiny (e.g. 4e-10 rad crossing on 1e8 mm edges!).
    let exactDenom = denom;
    if (Math.abs(exactDenom) <= 4 * Number.EPSILON * (Math.abs(dx1 * dy2) + Math.abs(dy1 * dx2))) {
      const [p1, e1] = twoProd(dx1, dy2);
      const [p2, e2] = twoProd(dy1, dx2);
      const [dHi, dLo] = twoDiff(p1, p2);
      exactDenom = dHi + (dLo + (e1 - e2));
    }
    if (exactDenom === 0) return null;
    const acx = c.x - a.x;
    const acy = c.y - a.y;
    const adx = d.x - a.x;
    const ady = d.y - a.y;
    const pc = Math.abs(dx1 * acy - dy1 * acx) / len1;
    const pd = Math.abs(dx1 * ady - dy1 * adx) / len1;
    if (pc <= 1e-9 || pd <= 1e-9) return null;
    const cax = a.x - c.x;
    const cay = a.y - c.y;
    const cbx = b.x - c.x;
    const cby = b.y - c.y;
    const pa = Math.abs(dx2 * cay - dy2 * cax) / len2;
    const pb = Math.abs(dx2 * cby - dy2 * cbx) / len2;
    if (pa <= 1e-9 || pb <= 1e-9) return null;
    const t = (acx * dy2 - acy * dx2) / exactDenom;
    const u = (acx * dy1 - acy * dx1) / exactDenom;
    // Absolute 1-nanometer physical endpoint-touch floor (independent of edge length, capped at 1e-6 fraction
    // for sub-millimeter edges) so crossings near the end of long edges (e.g. 0.05 mm on a 100,000 mm edge)
    // are always detected while post-boolean grazing vertex touches (<= 1e-6 mm) stay excluded!
    const tMin = Math.min(1e-6, 1e-6 / len1);
    const uMin = Math.min(1e-6, 1e-6 / len2);
    if (t > tMin && t < 1 - tMin && u > uMin && u < 1 - uMin) {
      return { x: a.x + t * dx1, y: a.y + t * dy1 };
    }
    return null;
  }
  const len1 = Math.sqrt(len1Sq);
  const len2 = Math.sqrt(len2Sq);
  // Anisotropic component-wise backward rounding bound (~4 ulps per axis): suppresses rotation/translation noise
  // on shared collinear edges between distinct contours WITHOUT swallowing shallow crossings at large X or Y!
  const uX = 4 * Number.EPSILON * Math.max(Math.abs(a.x), Math.abs(b.x), Math.abs(c.x), Math.abs(d.x));
  const uY = 4 * Number.EPSILON * Math.max(Math.abs(a.y), Math.abs(b.y), Math.abs(c.y), Math.abs(d.y));
  const errCross = (ux: number, uy: number, vx: number, vy: number) =>
    (Math.abs(ux) + Math.abs(vx)) * uY +
    (Math.abs(uy) + Math.abs(vy)) * uX +
    4 * Number.EPSILON * (Math.abs(ux * vy) + Math.abs(uy * vx));
  const denomEps = len1 * len2 * 1e-9 + errCross(dx1, dy1, dx2, dy2);
  if (Math.abs(denom) <= denomEps) return null;
  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const adx = d.x - a.x;
  const ady = d.y - a.y;
  const oc = dx1 * acy - dy1 * acx;
  const od = dx1 * ady - dy1 * adx;
  const errC = len1 * 1e-9 + errCross(dx1, dy1, acx, acy);
  const errD = len1 * 1e-9 + errCross(dx1, dy1, adx, ady);
  if (!((oc > errC && od < -errD) || (oc < -errC && od > errD))) return null;
  const cax = a.x - c.x;
  const cay = a.y - c.y;
  const cbx = b.x - c.x;
  const cby = b.y - c.y;
  const oa = dx2 * cay - dy2 * cax;
  const ob = dx2 * cby - dy2 * cbx;
  const errA = len2 * 1e-9 + errCross(dx2, dy2, cax, cay);
  const errB = len2 * 1e-9 + errCross(dx2, dy2, cbx, cby);
  if (!((oa > errA && ob < -errB) || (oa < -errA && ob > errB))) return null;
  const t = (acx * dy2 - acy * dx2) / denom;
  const u = (acx * dy1 - acy * dx1) / denom;
  const tMin = Math.min(1e-6, 1e-6 / len1);
  const uMin = Math.min(1e-6, 1e-6 / len2);
  if (t > tMin && t < 1 - tMin && u > uMin && u < 1 - uMin) {
    return { x: a.x + t * dx1, y: a.y + t * dy1 };
  }
  return null;
}

function polylinePerimeter(pts: readonly Point2D[], closed: boolean): number {
  if (pts.length < 2) return 0;
  let len = 0;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) len += dist(pts[i], pts[(i + 1) % pts.length]);
  return len;
}

function pointToSegDist(p: Point2D, a: Point2D, b: Point2D): { d: number; closest: Point2D } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { d: dist(p, a), closest: a };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: dist(p, closest), closest };
}

function segCrossesOrOverlaps(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  if (segIntersectPoint(a1, a2, b1, b2, true)) return true;
  // Detect positive-length collinear overlap between non-adjacent edges (double-cut retrace within one contour).
  // Symmetric: always project the shorter segment onto the longer segment's axis, and require strict collinearity
  // (`|u × v| <= 1e-4`) so non-collinear sharp V-tips (e.g. 0.04 mm over 10 mm, |u × v| ~ 0.004) are never flagged!
  let p1 = a1, p2 = a2, q1 = b1, q2 = b2;
  let lenP = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  let lenQ = Math.hypot(q2.x - q1.x, q2.y - q1.y);
  if (lenP <= 1e-3 || lenQ <= 1e-3) return false;
  if (lenP < lenQ) {
    p1 = b1; p2 = b2; q1 = a1; q2 = a2;
    const tmp = lenP; lenP = lenQ; lenQ = tmp;
  }
  const ux = (p2.x - p1.x) / lenP;
  const uy = (p2.y - p1.y) / lenP;
  const vx = (q2.x - q1.x) / lenQ;
  const vy = (q2.y - q1.y) / lenQ;
  if (Math.abs(ux * vy - uy * vx) > 1e-4) return false;
  const perp1 = -(q1.x - p1.x) * uy + (q1.y - p1.y) * ux;
  const perp2 = -(q2.x - p1.x) * uy + (q2.y - p1.y) * ux;
  if (Math.abs(perp1) > 1e-3 || Math.abs(perp2) > 1e-3) return false;
  const s1 = (q1.x - p1.x) * ux + (q1.y - p1.y) * uy;
  const s2 = (q2.x - p1.x) * ux + (q2.y - p1.y) * uy;
  const lo = Math.max(0, Math.min(s1, s2));
  const hi = Math.min(lenP, Math.max(s1, s2));
  return hi - lo > 1e-3;
}

function checkSelfIntersection(
  pts: readonly Point2D[],
  closed: boolean,
): { hit: boolean; truncated: boolean; at?: Point2D } {
  const n = pts.length;
  if (n < 3) return { hit: false, truncated: false };
  const segCount = closed ? n : n - 1;

  // 1. Coalesce exact collinear same-direction subdivisions (retaining all segments > 1e-9 mm matching
  // `segIntersectPoint`'s floor, with <= 1e-9 junction gap and <= 1e-6 mm transverse deviation guard so neither
  // micro-crossing segments nor dense curves are ever skipped!) into `nonDegSegs`, then check consecutive runs
  // for true 180° collinear hairpin retraces (`u1·u2 < 0 && |u1×u2| <= 1e-4` with both endpoints & midpoint <= 1e-3).
  const nonDegSegs: Array<{ a: Point2D; b: Point2D; len: number; ux: number; uy: number }> = [];
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = dist(a, b);
    if (len > 1e-9) {
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      if (nonDegSegs.length > 0) {
        const prev = nonDegSegs[nonDegSegs.length - 1];
        if (
          dist(prev.b, a) <= 1e-9 &&
          prev.ux * ux + prev.uy * uy > 1 - 1e-9 &&
          Math.abs(prev.ux * uy - prev.uy * ux) <= 1e-6 &&
          pointToSegDist(a, prev.a, b).d <= 1e-6
        ) {
          const nLen = dist(prev.a, b);
          if (nLen > 1e-9) {
            prev.b = b;
            prev.len = nLen;
            prev.ux = (b.x - prev.a.x) / nLen;
            prev.uy = (b.y - prev.a.y) / nLen;
            continue;
          }
        }
      }
      nonDegSegs.push({ a, b, len, ux, uy });
    }
  }
  if (closed && nonDegSegs.length >= 2) {
    const first = nonDegSegs[0];
    const last = nonDegSegs[nonDegSegs.length - 1];
    if (
      dist(last.b, first.a) <= 1e-9 &&
      last.ux * first.ux + last.uy * first.uy > 1 - 1e-9 &&
      Math.abs(last.ux * first.uy - last.uy * first.ux) <= 1e-6 &&
      pointToSegDist(first.a, last.a, first.b).d <= 1e-6
    ) {
      const nLen = dist(last.a, first.b);
      if (nLen > 1e-9) {
        first.a = last.a;
        first.len = nLen;
        first.ux = (first.b.x - last.a.x) / nLen;
        first.uy = (first.b.y - last.a.y) / nLen;
        nonDegSegs.pop();
      }
    }
  }
  const m = nonDegSegs.length;
  if (m < 2) return { hit: false, truncated: false };
  const adjPairs = closed ? m : m - 1;
  for (let k = 0; k < adjPairs; k++) {
    const s1 = nonDegSegs[k];
    const s2 = nonDegSegs[(k + 1) % m];
    if (Math.min(s1.len, s2.len) <= 1e-3) continue;
    if (s1.ux * s2.ux + s1.uy * s2.uy < 0 && Math.abs(s1.ux * s2.uy - s1.uy * s2.ux) <= 1e-4) {
      const shortSeg = s1.len <= s2.len ? s1 : s2;
      const longSeg = s1.len <= s2.len ? s2 : s1;
      const mid = { x: (shortSeg.a.x + shortSeg.b.x) * 0.5, y: (shortSeg.a.y + shortSeg.b.y) * 0.5 };
      if (
        pointToSegDist(mid, longSeg.a, longSeg.b).d <= 1e-3 &&
        pointToSegDist(shortSeg.a, longSeg.a, longSeg.b).d <= 1e-3 &&
        pointToSegDist(shortSeg.b, longSeg.a, longSeg.b).d <= 1e-3
      ) {
        return { hit: true, truncated: false, at: mid };
      }
    }
  }

  // Classify bent vertices landing strictly in the interior of a non-adjacent edge (`orient2dSignExact === 0`):
  // returns true ONLY when incoming & outgoing branches lie on strictly opposite sides of the edge (transverse
  // crossing), preserving same-side grazing touches cleanly!
  const vertexCrossesSeg = (
    e1: Point2D,
    e2: Point2D,
    prevPt: Point2D,
    v: Point2D,
    nextPt: Point2D,
  ): boolean => {
    if (orient2dSignExact(e1, e2, v) !== 0) return false;
    const edx = e2.x - e1.x;
    const edy = e2.y - e1.y;
    const eLen = Math.hypot(edx, edy);
    if (eLen <= 1e-9) return false;
    const proj = ((v.x - e1.x) * edx + (v.y - e1.y) * edy) / eLen;
    if (proj <= 1e-6 || proj >= eLen - 1e-6) return false;
    const oPrev = orient2dSignExact(e1, e2, prevPt);
    const oNext = orient2dSignExact(e1, e2, nextPt);
    if (oPrev === 0 || oNext === 0 || oPrev === oNext) return false;
    const dPrev = Math.abs(edx * (prevPt.y - e1.y) - edy * (prevPt.x - e1.x)) / eLen;
    const dNext = Math.abs(edx * (nextPt.y - e1.y) - edy * (nextPt.x - e1.x)) / eLen;
    return dPrev > 1e-9 && dNext > 1e-9;
  };
  const pairCrosses = (i: number, j: number): boolean => {
    const a1 = nonDegSegs[i].a;
    const a2 = nonDegSegs[i].b;
    const b1 = nonDegSegs[j].a;
    const b2 = nonDegSegs[j].b;
    if (segCrossesOrOverlaps(a1, a2, b1, b2)) return true;
    if ((closed || j > 0) && vertexCrossesSeg(a1, a2, nonDegSegs[(j - 1 + m) % m].a, b1, b2)) return true;
    if ((closed || i > 0) && vertexCrossesSeg(b1, b2, nonDegSegs[(i - 1 + m) % m].a, a1, a2)) return true;
    return false;
  };

  /** Where two crossing segments meet (for the "Needs attention" spot). */
  const segPairSpot = (i: number, j: number): Point2D => {
    const A = nonDegSegs[i];
    const B = nonDegSegs[j];
    return (
      segIntersectPoint(A.a, A.b, B.a, B.b) ?? {
        x: (A.a.x + A.b.x + B.a.x + B.b.x) / 4,
        y: (A.a.y + A.b.y + B.a.y + B.b.y) / 4,
      }
    );
  };
  if (m < (closed ? 4 : 3)) return { hit: false, truncated: false };
  if (m <= 256) {
    for (let i = 0; i < m; i++) {
      const a1 = nonDegSegs[i].a;
      const a2 = nonDegSegs[i].b;
      const minAx = Math.min(a1.x, a2.x) - 1e-3, maxAx = Math.max(a1.x, a2.x) + 1e-3;
      const minAy = Math.min(a1.y, a2.y) - 1e-3, maxAy = Math.max(a1.y, a2.y) + 1e-3;
      for (let j = i + 2; j < m; j++) {
        if (closed && i === 0 && j === m - 1) continue;
        const b1 = nonDegSegs[j].a;
        const b2 = nonDegSegs[j].b;
        if (
          Math.max(b1.x, b2.x) < minAx ||
          Math.min(b1.x, b2.x) > maxAx ||
          Math.max(b1.y, b2.y) < minAy ||
          Math.min(b1.y, b2.y) > maxAy
        ) {
          continue;
        }
        if (pairCrosses(i, j)) return { hit: true, truncated: false, at: segPairSpot(i, j) };
      }
    }
    return { hit: false, truncated: false };
  }

  // 2. Exact full-edge spatial sweep over coalesced `nonDegSegs` (ZERO vertex truncation!): sweep along whichever
  // axis (X or Y) has tighter average segment span so dense 2,000..50,000+ vertex contours check in O(N log N)!
  const minX = new Float64Array(m);
  const maxX = new Float64Array(m);
  const minY = new Float64Array(m);
  const maxY = new Float64Array(m);
  let sumSpanX = 0;
  let sumSpanY = 0;
  for (let i = 0; i < m; i++) {
    const a1 = nonDegSegs[i].a;
    const a2 = nonDegSegs[i].b;
    const lx = a1.x < a2.x ? a1.x : a2.x;
    const hx = a1.x > a2.x ? a1.x : a2.x;
    const ly = a1.y < a2.y ? a1.y : a2.y;
    const hy = a1.y > a2.y ? a1.y : a2.y;
    minX[i] = lx;
    maxX[i] = hx;
    minY[i] = ly;
    maxY[i] = hy;
    sumSpanX += hx - lx;
    sumSpanY += hy - ly;
  }
  const sweepX = sumSpanX <= sumSpanY;
  const priMin = sweepX ? minX : minY;
  const priMax = sweepX ? maxX : maxY;
  const secMin = sweepX ? minY : minX;
  const secMax = sweepX ? maxY : maxX;

  const order = new Int32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  order.sort((a, b) => priMin[a] - priMin[b]);

  const MAX_PAIR_TESTS = 5_000_000;
  let pairTests = 0;
  for (let oi = 0; oi < m; oi++) {
    const i = order[oi];
    const iPriMax = priMax[i] + 1e-3;
    const iSecMin = secMin[i] - 1e-3;
    const iSecMax = secMax[i] + 1e-3;
    for (let oj = oi + 1; oj < m; oj++) {
      const j = order[oj];
      if (priMin[j] > iPriMax) break;
      if (secMax[j] < iSecMin || secMin[j] > iSecMax) continue;
      const diff = Math.abs(i - j);
      if (diff <= 1 || (closed && diff === m - 1)) continue;
      if (++pairTests > MAX_PAIR_TESTS) return { hit: false, truncated: true };
      if (pairCrosses(i, j)) return { hit: true, truncated: false, at: segPairSpot(i, j) };
    }
  }
  return { hit: false, truncated: false };
}

function hasSelfIntersection(pts: readonly Point2D[], closed: boolean): boolean {
  return checkSelfIntersection(pts, closed).hit;
}

function findFirstLoopCrossing(ptsA: readonly Point2D[], ptsB: readonly Point2D[], bboxA?: BBox, bboxB?: BBox): Point2D | null {
  const nA = ptsA.length;
  const nB = ptsB.length;
  if (nA < 3 || nB < 3) return null;
  // Filter to only segments inside the overlap bbox of A and B for exact & fast detection!
  const ovMinX = bboxA && bboxB ? Math.max(bboxA.minX, bboxB.minX) - 1e-4 : -Infinity;
  const ovMaxX = bboxA && bboxB ? Math.min(bboxA.maxX, bboxB.maxX) + 1e-4 : Infinity;
  const ovMinY = bboxA && bboxB ? Math.max(bboxA.minY, bboxB.minY) - 1e-4 : -Infinity;
  const ovMaxY = bboxA && bboxB ? Math.min(bboxA.maxY, bboxB.maxY) + 1e-4 : Infinity;

  const segsA: number[] = [];
  for (let i = 0; i < nA; i++) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % nA];
    if (Math.max(a1.x, a2.x) < ovMinX || Math.min(a1.x, a2.x) > ovMaxX || Math.max(a1.y, a2.y) < ovMinY || Math.min(a1.y, a2.y) > ovMaxY) {
      continue;
    }
    segsA.push(i);
  }
  if (segsA.length === 0) return null;

  const segsB: number[] = [];
  for (let j = 0; j < nB; j++) {
    const b1 = ptsB[j];
    const b2 = ptsB[(j + 1) % nB];
    if (Math.max(b1.x, b2.x) < ovMinX || Math.min(b1.x, b2.x) > ovMaxX || Math.max(b1.y, b2.y) < ovMinY || Math.min(b1.y, b2.y) > ovMaxY) {
      continue;
    }
    segsB.push(j);
  }
  if (segsB.length === 0) return null;

  for (const i of segsA) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % nA];
    const minAx = Math.min(a1.x, a2.x), maxAx = Math.max(a1.x, a2.x);
    const minAy = Math.min(a1.y, a2.y), maxAy = Math.max(a1.y, a2.y);
    for (const j of segsB) {
      const b1 = ptsB[j];
      const b2 = ptsB[(j + 1) % nB];
      if (Math.max(b1.x, b2.x) < minAx || Math.min(b1.x, b2.x) > maxAx || Math.max(b1.y, b2.y) < minAy || Math.min(b1.y, b2.y) > maxAy) {
        continue;
      }
      const hit = segIntersectPoint(a1, a2, b1, b2);
      if (hit) return hit;
    }
  }

  // Also detect partial overlaps whose boundaries meet at exact T-junctions or collinear shared edges
  // (e.g. two overlapping rectangles sharing the same top/bottom baseline): check symmetrically (A in B and B in A).
  const checkPartial = (src: readonly Point2D[], dst: readonly Point2D[], dstSegs: readonly number[]): Point2D | null => {
    let insidePt: Point2D | null = null;
    let hasOutside = false;
    const nS = src.length;
    const nD = dst.length;
    const step = Math.max(1, Math.floor(nS / 24));
    for (let i = 0; i < nS; i += step) {
      const p1 = src[i];
      const p2 = src[(i + 1) % nS];
      const mid = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
      let onBoundary = false;
      for (const j of dstSegs) {
        if (pointToSegDist(mid, dst[j], dst[(j + 1) % nD]).d < 1e-3) {
          onBoundary = true;
          break;
        }
      }
      if (onBoundary) continue;
      if (pointInPolygon(mid, dst)) {
        if (!insidePt) insidePt = mid;
      } else {
        hasOutside = true;
      }
      if (insidePt && hasOutside) return insidePt;
    }
    return null;
  };
  return checkPartial(ptsA, ptsB, segsB) ?? checkPartial(ptsB, ptsA, segsA);
}

function scaleEntity(e: CadEntity, factor: number, origin: Point2D): CadEntity {
  if (Math.abs(factor - 1) < 1e-9) return e;
  const sp = (p: Point2D): Point2D => ({
    x: origin.x + (p.x - origin.x) * factor,
    y: origin.y + (p.y - origin.y) * factor,
  });
  switch (e.type) {
    case 'line':
      return { ...e, p1: sp(e.p1), p2: sp(e.p2) };
    case 'circle':
      return { ...e, center: sp(e.center), radius: e.radius * factor };
    case 'arc':
      return { ...e, center: sp(e.center), radius: e.radius * factor };
    case 'polyline':
      return {
        ...e,
        vertices: e.vertices.map((v) => ({ ...v, x: origin.x + (v.x - origin.x) * factor, y: origin.y + (v.y - origin.y) * factor })),
      };
    case 'ellipse':
      return {
        ...e,
        center: sp(e.center),
        rx: e.rx * factor,
        ry: e.ry * factor,
      };
    case 'spline':
      return { ...e, points: e.points.map(sp) };
    default:
      return e;
  }
}

// ---------------------------------------------------------------------------------------------
// Layer & Color Role Classification
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Micro-Segment Removal, Duplicate Detection & Smooth Tangent Arc Fitting
// ---------------------------------------------------------------------------------------------

function cleanMicroSegments(pts: readonly Point2D[], closed: boolean, minSegMm: number): { pts: Point2D[]; removed: number } {
  if (pts.length < 3 || minSegMm <= 0) return { pts: pts.slice(), removed: 0 };
  const out: Point2D[] = [pts[0]];
  let removed = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1];
    const cur = pts[i];
    const d = dist(prev, cur);
    if (d < minSegMm) {
      // Preserve sharp corner if last point of an open polyline
      if (!closed && i === pts.length - 1) {
        out[out.length - 1] = cur;
      }
      removed++;
    } else {
      out.push(cur);
    }
  }
  if (closed && out.length > 3 && dist(out[0], out[out.length - 1]) < minSegMm) {
    out.pop();
    removed++;
  }
  if (out.length < (closed ? 3 : 2)) return { pts: pts.slice(), removed: 0 };
  return { pts: out, removed };
}

function polygonCentroid(pts: readonly Point2D[]): Point2D {
  if (pts.length === 0) return { x: 0, y: 0 };
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) > 1e-9) {
    return { x: cx / (3 * area2), y: cy / (3 * area2) };
  }
  let sx = 0, sy = 0;
  for (const p of pts) { sx += p.x; sy += p.y; }
  return { x: sx / pts.length, y: sy / pts.length };
}

function entityExactBBox(e: CadEntity, tolMm = 0.02): BBox | null {
  switch (e.type) {
    case 'line':
      return {
        minX: Math.min(e.p1.x, e.p2.x),
        minY: Math.min(e.p1.y, e.p2.y),
        maxX: Math.max(e.p1.x, e.p2.x),
        maxY: Math.max(e.p1.y, e.p2.y),
      };
    case 'circle':
      return {
        minX: e.center.x - e.radius,
        minY: e.center.y - e.radius,
        maxX: e.center.x + e.radius,
        maxY: e.center.y + e.radius,
      };
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      if (isArcFullCircle(e)) {
        return {
          minX: e.center.x - e.radius,
          minY: e.center.y - e.radius,
          maxX: e.center.x + e.radius,
          maxY: e.center.y + e.radius,
        };
      }
      const pts: Point2D[] = [
        { x: e.center.x + e.radius * Math.cos(s), y: e.center.y + e.radius * Math.sin(s) },
        { x: e.center.x + e.radius * Math.cos(s + sweep), y: e.center.y + e.radius * Math.sin(s + sweep) },
      ];
      const baseTurn = Math.floor(s / (Math.PI * 0.5)) * (Math.PI * 0.5);
      for (let k = 1; k <= 4; k++) {
        const a = baseTurn + k * Math.PI * 0.5;
        if (a > s && a < s + sweep) {
          pts.push({ x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) });
        }
      }
      return bboxOfPts(pts);
    }
    case 'polyline': {
      const v = e.vertices;
      if (v.length === 0) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const push = (x: number, y: number) => {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      };
      for (const p of v) push(p.x, p.y);
      const segs = e.closed ? v.length : Math.max(0, v.length - 1);
      for (let i = 0; i < segs; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a.bulge && Math.abs(a.bulge) > 1e-6) {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const chord = Math.hypot(dx, dy);
          if (chord > 1e-9) {
            const theta = 4 * Math.atan(a.bulge);
            const sinHalf = Math.sin(Math.abs(theta) * 0.5);
            if (sinHalf > 1e-7) {
              const r = chord / (2 * sinHalf);
              const cotHalf = Math.cos(theta * 0.5) / Math.sin(theta * 0.5);
              const mx = (a.x + b.x) * 0.5;
              const my = (a.y + b.y) * 0.5;
              const cx = mx - (dy * 0.5) * cotHalf;
              const cy = my + (dx * 0.5) * cotHalf;
              const sAng = Math.atan2(a.y - cy, a.x - cx);
              const dir = theta >= 0 ? 1 : -1;
              const sweepAbs = Math.abs(theta);
              for (let k = 0; k < 4; k++) {
                const card = k * Math.PI * 0.5;
                let diff = (card - sAng) * dir;
                while (diff < 0) diff += TWO_PI;
                while (diff >= TWO_PI) diff -= TWO_PI;
                if (diff > 1e-7 && diff < sweepAbs - 1e-7) {
                  push(cx + r * Math.cos(card), cy + r * Math.sin(card));
                }
              }
            }
          }
        }
      }
      return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
    }
    case 'ellipse': {
      if (isEntityClosed(e)) {
        const rot = e.rotation ?? 0;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const halfW = Math.hypot(e.rx * cosR, e.ry * sinR);
        const halfH = Math.hypot(e.rx * sinR, e.ry * cosR);
        return {
          minX: e.center.x - halfW,
          minY: e.center.y - halfH,
          maxX: e.center.x + halfW,
          maxY: e.center.y + halfH,
        };
      }
      return bboxOfPts(sampleEntityPoints(e, Math.min(tolMm, 0.01)).pts);
    }
    default:
      return bboxOfPts(sampleEntityPoints(e, Math.min(tolMm, 0.01)).pts);
  }
}

interface SegSpatialIndex {
  cellSize: number;
  cells: Map<string, number[]>;
  largeSegs: number[];
}

function buildSegSpatialIndex(
  pts: readonly Point2D[],
  closed: boolean,
  segIndices: readonly number[] | null,
  cellSize: number,
): SegSpatialIndex {
  const cs = Math.max(0.05, cellSize);
  const cells = new Map<string, number[]>();
  const largeSegs: number[] = [];
  const n = pts.length;
  const count = segIndices ? segIndices.length : closed ? n : Math.max(0, n - 1);
  for (let idx = 0; idx < count; idx++) {
    const i = segIndices ? segIndices[idx] : idx;
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const gx0 = Math.floor(Math.min(a.x, b.x) / cs);
    const gx1 = Math.floor(Math.max(a.x, b.x) / cs);
    const gy0 = Math.floor(Math.min(a.y, b.y) / cs);
    const gy1 = Math.floor(Math.max(a.y, b.y) / cs);
    const span = (gx1 - gx0 + 1) * (gy1 - gy0 + 1);
    if (span > 64) {
      largeSegs.push(i);
      continue;
    }
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        let arr = cells.get(key);
        if (!arr) {
          arr = [];
          cells.set(key, arr);
        }
        arr.push(i);
      }
    }
  }
  return { cellSize: cs, cells, largeSegs };
}

function pointToIndexedBoundaryDist(
  p: Point2D,
  pts: readonly Point2D[],
  index: SegSpatialIndex,
  maxRadius: number,
): { d: number; closest: Point2D | null } {
  const cs = index.cellSize;
  const gx0 = Math.floor((p.x - maxRadius) / cs);
  const gx1 = Math.floor((p.x + maxRadius) / cs);
  const gy0 = Math.floor((p.y - maxRadius) / cs);
  const gy1 = Math.floor((p.y + maxRadius) / cs);
  const n = pts.length;
  let bestD = Infinity;
  let bestPt: Point2D | null = null;
  const seen = new Set<number>();

  const testSeg = (j: number) => {
    const b1 = pts[j];
    const b2 = pts[(j + 1) % n];
    if (
      p.x < Math.min(b1.x, b2.x) - maxRadius ||
      p.x > Math.max(b1.x, b2.x) + maxRadius ||
      p.y < Math.min(b1.y, b2.y) - maxRadius ||
      p.y > Math.max(b1.y, b2.y) + maxRadius
    ) {
      return;
    }
    const res = pointToSegDist(p, b1, b2);
    if (res.d < bestD) {
      bestD = res.d;
      bestPt = res.closest;
    }
  };

  for (const j of index.largeSegs) testSeg(j);
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gy = gy0; gy <= gy1; gy++) {
      const bucket = index.cells.get(`${gx},${gy}`);
      if (!bucket) continue;
      for (const j of bucket) {
        if (seen.has(j)) continue;
        seen.add(j);
        testSeg(j);
        if (bestD <= 1e-6) return { d: bestD, closest: bestPt };
      }
    }
  }
  return { d: bestD, closest: bestPt };
}

/**
 * Exact unsampled bidirectional geometric equivalence check using a 2D spatial index:
 * inspects EVERY vertex and EVERY segment midpoint so no small notch can slip between samples,
 * and works across different entity representations (e.g. native Circle vs 2-bulge closed polyline).
 */
function areCurvesGeometricallyEquivalent(
  ptsA: readonly Point2D[],
  closedA: boolean,
  ptsB: readonly Point2D[],
  closedB: boolean,
  tolMm: number,
  strictTol = false,
): boolean {
  if (closedA !== closedB || ptsA.length < 2 || ptsB.length < 2) return false;
  const tol = strictTol ? Math.max(1e-4, tolMm) : Math.max(0.05, tolMm * 1.5);
  if (!closedA) {
    const fwd = samePt(ptsA[0], ptsB[0], tol) && samePt(ptsA[ptsA.length - 1], ptsB[ptsB.length - 1], tol);
    const rev = samePt(ptsA[0], ptsB[ptsB.length - 1], tol) && samePt(ptsA[ptsA.length - 1], ptsB[0], tol);
    if (!fwd && !rev) return false;
  }
  const checkOneWay = (src: readonly Point2D[], dst: readonly Point2D[], closed: boolean): boolean => {
    const bb = bboxOfPts(dst);
    const diag = bb ? Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY) : 10;
    const index = buildSegSpatialIndex(dst, closed, null, Math.max(tol * 4, diag / 48));
    const segCount = closed ? src.length : src.length - 1;
    for (let i = 0; i < src.length; i++) {
      if (pointToIndexedBoundaryDist(src[i], dst, index, tol).d > tol) return false;
    }
    for (let i = 0; i < segCount; i++) {
      const a = src[i];
      const b = src[(i + 1) % src.length];
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (pointToIndexedBoundaryDist(mid, dst, index, tol).d > tol) return false;
    }
    return true;
  };
  return checkOneWay(ptsA, ptsB, closedA) && checkOneWay(ptsB, ptsA, closedB);
}

/** Representation-independent geometric signature for spatial-grid deduplication. */
function entityCanonicalSignature(
  e: CadEntity,
  tolMm: number,
): { pts: Point2D[]; closed: boolean; bbox: BBox; perim: number } | null {
  const { pts, closed } = sampleEntityPoints(e, Math.max(0.02, tolMm * 0.4));
  if (pts.length < 2) return null;
  const bbox = entityExactBBox(e, Math.max(0.02, tolMm * 0.4)) ?? bboxOfPts(pts);
  if (!bbox) return null;
  const perim = polylinePerimeter(pts, closed);
  return { pts, closed, bbox, perim };
}

function tryFitArcSubrange(
  pts: readonly Point2D[],
  startIdx: number,
  endIdx: number,
  tolMm: number,
): { kind: 'line' } | { kind: 'arc'; bulge: number } | null {
  const a = pts[startIdx];
  const b = pts[endIdx];
  const chord = dist(a, b);
  if (chord < 1e-6) return null;

  // 1. Check straight line fit
  const dx = (b.x - a.x) / chord;
  const dy = (b.y - a.y) / chord;
  let maxLineErr = 0;
  for (let k = startIdx + 1; k < endIdx; k++) {
    const px = pts[k].x - a.x;
    const py = pts[k].y - a.y;
    const proj = px * dx + py * dy;
    if (proj < -tolMm || proj > chord + tolMm) {
      maxLineErr = Infinity;
      break;
    }
    const perp = Math.abs(px * dy - py * dx);
    if (perp > maxLineErr) maxLineErr = perp;
    if (maxLineErr > tolMm) break;
  }
  if (maxLineErr <= tolMm) return { kind: 'line' };

  // 2. Check circular arc fit via circumcircle of (a, mid, b).
  // Require at least 4 points (3 segments) so we have genuine overdetermined error checking
  // (any 3 points lie on their own circumcircle with 0 residual, which would round corners!).
  if (endIdx - startIdx < 3) return null;
  const mid = pts[Math.floor((startIdx + endIdx) / 2)];
  const ax = a.x - mid.x;
  const ay = a.y - mid.y;
  const bx = b.x - mid.x;
  const by = b.y - mid.y;
  const denom = 2 * (ax * by - ay * bx);
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const ux = (by * a2 - ay * b2) / denom;
  const uy = (ax * b2 - bx * a2) / denom;
  const cx = mid.x + ux;
  const cy = mid.y + uy;
  const r = Math.hypot(ux, uy);
  if (!Number.isFinite(r) || r < 0.05 || r > 50_000) return null;

  // Verify every interior point AND segment midpoint stays within tolMm of the fitted circle and advances monotonically
  let prevAng = Math.atan2(a.y - cy, a.x - cx);
  let sign = 0;
  let totalSweep = 0;
  for (let k = startIdx + 1; k <= endIdx; k++) {
    const prevP = pts[k - 1];
    const p = pts[k];
    const radErr = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
    if (radErr > tolMm) return null;
    // Check TRUE flat-chord-to-arc sagitta deviation at every segment midpoint against the fitted circle radius!
    const segMidX = (prevP.x + p.x) * 0.5;
    const segMidY = (prevP.y + p.y) * 0.5;
    const midErr = Math.abs(Math.hypot(segMidX - cx, segMidY - cy) - r);
    if (midErr > tolMm) return null;

    const ang = Math.atan2(p.y - cy, p.x - cx);
    let dAng = ang - prevAng;
    while (dAng > Math.PI) dAng -= TWO_PI;
    while (dAng <= -Math.PI) dAng += TWO_PI;
    if (Math.abs(dAng) < 1e-7) continue;
    const s = dAng > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return null;
    totalSweep += dAng;
    prevAng = ang;
    if (Math.abs(totalSweep) > Math.PI * 0.85) return null;
  }
  if (Math.abs(totalSweep) < 0.001) return null;

  // Verify endpoint tangency: first & last chords must be nearly perpendicular to their radii (< ~18 deg)
  const checkEndTangent = (pEnd: Point2D, pAdj: Point2D, dirSign: number): boolean => {
    const tx = (pAdj.x - pEnd.x) * dirSign;
    const ty = (pAdj.y - pEnd.y) * dirSign;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) return false;
    // Expected tangent along sweep direction is (-sign * ry, sign * rx)
    const rx = pEnd.x - cx;
    const ry = pEnd.y - cy;
    const rl = Math.hypot(rx, ry);
    if (rl < 1e-6) return false;
    const etx = (-sign * ry) / rl;
    const ety = (sign * rx) / rl;
    const dot = (tx * etx + ty * ety) / tl;
    return dot >= 0.94; // within ~19.9 deg
  };
  if (!checkEndTangent(a, pts[startIdx + 1], 1) || !checkEndTangent(b, pts[endIdx - 1], -1)) {
    return null;
  }

  const sagitta = r * (1 - Math.cos(Math.abs(totalSweep) * 0.5));
  if (sagitta <= tolMm * 0.5) return { kind: 'line' };

  const bulge = Math.tan(totalSweep * 0.25);
  if (!Number.isFinite(bulge) || Math.abs(bulge) > 0.9) return null;
  return { kind: 'arc', bulge };
}

function tryFitWholeCircle(pts: readonly Point2D[], tolMm: number): { center: Point2D; radius: number } | null {
  if (pts.length < 12) return null;
  let mx = 0, my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0, sz = 0;
  for (const p of pts) {
    const x = p.x - mx;
    const y = p.y - my;
    const z = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const det = 4 * (sxx * syy - sxy * sxy);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
  const a = (2 * syy * sxz - 2 * sxy * syz) / det;
  const b = (2 * sxx * syz - 2 * sxy * sxz) / det;
  const rSq = a * a + b * b + sz / pts.length;
  if (!Number.isFinite(rSq) || rSq <= 1e-4) return null;
  const cx = mx + a;
  const cy = my + b;
  const r = Math.sqrt(rSq);
  if (!Number.isFinite(r) || r < 0.05 || r > 50_000) return null;
  const maxErr = tolMm;
  let prevAng = Math.atan2(pts[0].y - cy, pts[0].x - cx);
  let sign = 0;
  let sweep = 0;
  for (let i = 1; i <= pts.length; i++) {
    const prevP = pts[i - 1];
    const p = pts[i % pts.length];
    if (Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) > maxErr) return null;
    // Also verify every edge midpoint stays within absolute tolMm of radius r (prevents rounding regular polygons!)
    const midX = (prevP.x + p.x) * 0.5;
    const midY = (prevP.y + p.y) * 0.5;
    if (Math.abs(Math.hypot(midX - cx, midY - cy) - r) > maxErr) return null;
    const ang = Math.atan2(p.y - cy, p.x - cx);
    let d = ang - prevAng;
    while (d > Math.PI) d -= TWO_PI;
    while (d <= -Math.PI) d += TWO_PI;
    if (Math.abs(d) > 1e-6) {
      const s = d > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return null;
      sweep += d;
    }
    prevAng = ang;
  }
  if (Math.abs(Math.abs(sweep) - TWO_PI) > 0.05) return null;
  return { center: { x: cx, y: cy }, radius: r };
}

/**
 * Fit smooth tangent circular arcs + lines to a polyline/spline point chain within `tolMm`,
 * splitting at sharp corners (> 20 deg) so deliberate polygon corners are preserved 100%.
 */
export function fitSmoothArcsToPoints(
  rawPts: readonly Point2D[],
  closed: boolean,
  tolMm: number,
): { circle?: { center: Point2D; radius: number }; vertices: PolylineVertex[]; arcCount: number } {
  const pts = rawPts.slice();
  if (closed && pts.length > 2 && samePt(pts[0], pts[pts.length - 1], 1e-4)) pts.pop();
  if (pts.length < (closed ? 3 : 2)) {
    return { vertices: pts.map((p) => ({ x: p.x, y: p.y })), arcCount: 0 };
  }

  // Detect sharp corners (> 20 deg turning angle) BEFORE whole-circle conversion so regular polygons stay faceted!
  const cosCorner = Math.cos((20 * Math.PI) / 180);
  if (closed) {
    let hasCorner = false;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const cur = pts[i];
      const next = pts[(i + 1) % pts.length];
      const v1x = cur.x - prev.x, v1y = cur.y - prev.y;
      const v2x = next.x - cur.x, v2y = next.y - cur.y;
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 > 1e-6 && l2 > 1e-6 && (v1x * v2x + v1y * v2y) / (l1 * l2) < cosCorner) {
        hasCorner = true;
        break;
      }
    }
    if (!hasCorner) {
      const circle = tryFitWholeCircle(pts, tolMm);
      if (circle) return { circle, vertices: [], arcCount: 1 };
    }
  }

  // Build open chain (duplicate start at end when closed)
  const chain: Point2D[] = closed ? [...pts, pts[0]] : pts;
  const n = chain.length;

  const cornerIndices: number[] = [0];
  for (let i = 1; i < n - 1; i++) {
    const v1x = chain[i].x - chain[i - 1].x;
    const v1y = chain[i].y - chain[i - 1].y;
    const v2x = chain[i + 1].x - chain[i].x;
    const v2y = chain[i + 1].y - chain[i].y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cos < cosCorner) cornerIndices.push(i);
    }
  }
  cornerIndices.push(n - 1);

  const vertices: PolylineVertex[] = [];
  let arcCount = 0;

  for (let c = 0; c < cornerIndices.length - 1; c++) {
    let i = cornerIndices[c];
    const runEnd = cornerIndices[c + 1];
    while (i < runEnd) {
      let bestEnd = i + 1;
      let bestFit: { kind: 'line' } | { kind: 'arc'; bulge: number } = { kind: 'line' };

      // Check straight 2-step first, then exponential search from step = 3 (min span for circular arc)
      if (i + 2 <= runEnd) {
        const fit2 = tryFitArcSubrange(chain, i, i + 2, tolMm);
        if (fit2) {
          bestEnd = i + 2;
          bestFit = fit2;
        }
      }
      let step = 3;
      while (i + step <= runEnd) {
        const fit = tryFitArcSubrange(chain, i, i + step, tolMm);
        if (!fit) break;
        bestEnd = i + step;
        bestFit = fit;
        step *= 2;
      }
      let lo = bestEnd + 1;
      let hi = Math.min(runEnd, i + step - 1);
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const fit = tryFitArcSubrange(chain, i, mid, tolMm);
        if (fit) {
          bestEnd = mid;
          bestFit = fit;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      if (bestFit.kind === 'arc') {
        vertices.push({ x: chain[i].x, y: chain[i].y, bulge: bestFit.bulge });
        arcCount++;
      } else {
        vertices.push({ x: chain[i].x, y: chain[i].y });
      }
      i = bestEnd;
    }
  }

  if (!closed) {
    vertices.push({ x: chain[n - 1].x, y: chain[n - 1].y });
  }
  return { vertices, arcCount };
}

function optimizeEntityCurves(
  e: CadEntity,
  mode: AiLaserCurveMode,
  tolMm: number,
  minSegMm: number,
  isFreshCurved = false,
): { entity: CadEntity; microRemoved: number; arcsFitted: number; samplingTruncated?: boolean } {
  if (e.type === 'circle' || e.type === 'arc' || e.type === 'line') {
    return { entity: e, microRemoved: 0, arcsFitted: 0 };
  }

  if (mode === 'exact') {
    if (
      !isFreshCurved &&
      e.type === 'polyline' &&
      minSegMm > 0 &&
      !e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6)
    ) {
      const cleaned = cleanMicroSegments(e.vertices, Boolean(e.closed), minSegMm);
      if (cleaned.removed > 0) {
        return {
          entity: { ...e, vertices: cleaned.pts.map((p) => ({ x: p.x, y: p.y })) },
          microRemoved: cleaned.removed,
          arcsFitted: 0,
        };
      }
    }
    return { entity: e, microRemoved: 0, arcsFitted: 0 };
  }

  // `fit-arcs` mode: optimize splines, ellipses, and polylines (preserving existing exact bulges!)
  if (e.type === 'polyline' && e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6)) {
    // Preserve exact bulged arcs while fitting smooth arcs to any dense un-bulged curve runs!
    const v = e.vertices;
    const isClosed = Boolean(e.closed);
    const n = v.length;
    if (n < 6) return { entity: e, microRemoved: 0, arcsFitted: 0 };
    const segCount = isClosed ? n : n - 1;
    const newVerts: PolylineVertex[] = [];
    let totalMicro = 0;
    let totalArcs = 0;
    let i = 0;
    while (i < segCount) {
      if (v[i].bulge && Math.abs(v[i].bulge!) > 1e-6) {
        newVerts.push({ ...v[i] });
        i++;
      } else {
        const runPts: Point2D[] = [{ x: v[i].x, y: v[i].y }];
        while (i < segCount && !(v[i].bulge && Math.abs(v[i].bulge!) > 1e-6)) {
          const nxt = v[(i + 1) % n];
          runPts.push({ x: nxt.x, y: nxt.y });
          i++;
        }
        if (runPts.length >= 4) {
          const cleaned = isFreshCurved
            ? { pts: runPts, removed: 0 }
            : cleanMicroSegments(runPts, false, Math.min(minSegMm, tolMm * 0.25));
          totalMicro += cleaned.removed;
          const fitted = fitSmoothArcsToPoints(cleaned.pts, false, isFreshCurved ? tolMm * 0.75 : tolMm);
          totalArcs += fitted.arcCount;
          for (let k = 0; k < fitted.vertices.length - 1; k++) newVerts.push(fitted.vertices[k]);
        } else {
          for (let k = 0; k < runPts.length - 1; k++) newVerts.push({ x: runPts[k].x, y: runPts[k].y });
        }
      }
    }
    if (!isClosed) newVerts.push({ x: v[n - 1].x, y: v[n - 1].y });
    const minMixedVerts = isClosed && totalArcs === 0 ? 3 : 2;
    if (newVerts.length >= minMixedVerts && newVerts.length < v.length) {
      return {
        entity: { ...e, vertices: newVerts },
        microRemoved: totalMicro,
        arcsFitted: totalArcs,
      };
    }
    return { entity: e, microRemoved: 0, arcsFitted: 0 };
  }

  const shouldFit = e.type === 'spline' || e.type === 'ellipse' || e.type === 'polyline';

  if (!shouldFit) {
    return { entity: e, microRemoved: 0, arcsFitted: 0 };
  }

  const isParametricCurve = e.type === 'spline' || e.type === 'ellipse';
  const sampled = sampleEntityPoints(e, isParametricCurve ? Math.min(0.01, tolMm * 0.25) : Math.max(0.01, tolMm * 0.5));
  if (sampled.pts.length < 2) return { entity: e, microRemoved: 0, arcsFitted: 0, samplingTruncated: sampled.truncated };

  const preserveSampledTolerance = isParametricCurve || isFreshCurved;
  const cleaned = preserveSampledTolerance
    ? { pts: sampled.pts, removed: 0 }
    : cleanMicroSegments(sampled.pts, sampled.closed, minSegMm);
  const fitted = fitSmoothArcsToPoints(cleaned.pts, sampled.closed, preserveSampledTolerance ? tolMm * 0.75 : tolMm);

  const baseStyle = {
    id: e.id,
    layer: e.layer,
    color: e.color,
    colorAci: e.colorAci,
    linetype: e.linetype,
    lineweight: e.lineweight,
    ltscale: e.ltscale,
    visible: true,
  };

  if (fitted.circle) {
    return {
      entity: {
        ...baseStyle,
        type: 'circle',
        center: fitted.circle.center,
        radius: fitted.circle.radius,
      },
      microRemoved: cleaned.removed,
      arcsFitted: 1,
      samplingTruncated: sampled.truncated,
    };
  }

  if (fitted.vertices.length === 2 && !sampled.closed && !fitted.vertices[0].bulge) {
    return {
      entity: {
        ...baseStyle,
        type: 'line',
        p1: { x: fitted.vertices[0].x, y: fitted.vertices[0].y },
        p2: { x: fitted.vertices[1].x, y: fitted.vertices[1].y },
      },
      microRemoved: cleaned.removed,
      arcsFitted: 0,
      samplingTruncated: sampled.truncated,
    };
  }

  const minFittedVerts = sampled.closed && fitted.arcCount === 0 ? 3 : 2;
  if (fitted.vertices.length >= minFittedVerts) {
    return {
      entity: {
        ...baseStyle,
        type: 'polyline',
        vertices: fitted.vertices,
        closed: sampled.closed,
      },
      microRemoved: cleaned.removed,
      arcsFitted: fitted.arcCount,
      samplingTruncated: sampled.truncated,
    };
  }

  return { entity: e, microRemoved: cleaned.removed, arcsFitted: 0, samplingTruncated: sampled.truncated };
}

// ---------------------------------------------------------------------------------------------
// Open-Path Joining & Stroke-to-Slot Expansion
// ---------------------------------------------------------------------------------------------

function entityToOpenVertices(e: CadEntity, tolMm: number): PolylineVertex[] {
  if (e.type === 'line') return [{ x: e.p1.x, y: e.p1.y }, { x: e.p2.x, y: e.p2.y }];
  if (e.type === 'arc') {
    const { s, sweep } = arcCcw(e);
    const p1 = { x: e.center.x + e.radius * Math.cos(s), y: e.center.y + e.radius * Math.sin(s) };
    const p2 = { x: e.center.x + e.radius * Math.cos(s + sweep), y: e.center.y + e.radius * Math.sin(s + sweep) };
    if (sweep <= Math.PI * 1.9) {
      return [{ x: p1.x, y: p1.y, bulge: Math.tan(sweep * 0.25) }, { x: p2.x, y: p2.y }];
    }
    const mid = s + sweep * 0.5;
    const pm = { x: e.center.x + e.radius * Math.cos(mid), y: e.center.y + e.radius * Math.sin(mid) };
    const b = Math.tan(sweep * 0.125);
    return [{ x: p1.x, y: p1.y, bulge: b }, { x: pm.x, y: pm.y, bulge: b }, { x: p2.x, y: p2.y }];
  }
  if (e.type === 'polyline') return e.vertices.map((v) => ({ ...v }));
  const sampled = sampleEntityPoints(e, tolMm);
  return sampled.pts.map((p) => ({ x: p.x, y: p.y }));
}

function reversePolylineVertices(verts: readonly PolylineVertex[]): PolylineVertex[] {
  const n = verts.length;
  const out: PolylineVertex[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const src = verts[n - 1 - i];
    const prevSrc = i < n - 1 ? verts[n - 2 - i] : null;
    const bulge = prevSrc?.bulge ? -prevSrc.bulge : undefined;
    out[i] = bulge ? { x: src.x, y: src.y, bulge } : { x: src.x, y: src.y };
  }
  return out;
}

type JoinSegKind = 'straight' | 'exact-curve' | 'spline';

/**
 * Short straight pieces that close the gaps (more than `joinTolMm`, at most `closeGapMm`) between the free ends of
 * different open CUT paths on the same source layer, where that closes a contour. See `findOutlineGapBridges`.
 */
function addOutlineGapBridges(
  cutOpen: ReadonlyArray<{ entity: CadEntity; sourceLayer: string }>,
  joinTolMm: number,
  closeGapMm: number,
  curveTolMm: number,
): Array<{ item: { entity: CadEntity; sourceLayer: string }; gap: OutlineGapBridge }> {
  const out: Array<{ item: { entity: CadEntity; sourceLayer: string }; gap: OutlineGapBridge }> = [];
  if (cutOpen.length < 2 || !(closeGapMm > joinTolMm)) return out;
  const byLayer = new Map<string, number[]>();
  cutOpen.forEach((c, i) => {
    if (!entityEndpoints(c.entity)) return;
    const l = byLayer.get(c.sourceLayer);
    if (l) l.push(i);
    else byLayer.set(c.sourceLayer, [i]);
  });
  for (const [sourceLayer, idxs] of byLayer) {
    if (idxs.length < 2) continue;
    const paths = idxs.map((i) => entityEndpoints(cutOpen[i].entity)!);
    const outDir = (o: number, atEnd: boolean): Point2D | null => {
      const ep = paths[o];
      const s = sampleEntityPoints(cutOpen[idxs[o]].entity, curveTolMm).pts;
      if (s.length < 2) return null;
      const pts = dist(s[0], ep.start) <= dist(s[s.length - 1], ep.start) ? s : s.slice().reverse();
      const tip = atEnd ? ep.end : ep.start;
      for (let k = 1; k < pts.length; k++) {
        const q = atEnd ? pts[pts.length - 1 - k] : pts[k];
        const d = dist(tip, q);
        if (d > 1e-6) return { x: (tip.x - q.x) / d, y: (tip.y - q.y) / d };
      }
      return null;
    };
    for (const gap of findOutlineGapBridges(paths, outDir, joinTolMm, closeGapMm)) {
      const src = cutOpen[idxs[gap.a.path]].entity;
      const line: CadEntity = {
        id: createId(),
        type: 'line',
        layer: src.layer,
        color: src.color,
        colorAci: src.colorAci,
        linetype: src.linetype,
        lineweight: src.lineweight,
        ltscale: src.ltscale,
        visible: true,
        p1: { x: gap.from.x, y: gap.from.y },
        p2: { x: gap.to.x, y: gap.to.y },
      };
      out.push({ item: { entity: line, sourceLayer }, gap });
    }
  }
  return out;
}

/**
 * Number of drawn lines removed as doubles (laser-heal-ux-01), counted the way the user can find them in the drawing
 * and independent of the order of the lines: the lines involved are taken longest first, and a line counts when it
 * lies completely on lines already kept. A removed piece of a line that only partly overlapped another counts as one
 * line too, unless it belongs to such a double.
 */
export function countDrawnDoubles(
  removals: ReadonlyArray<{ roots: readonly string[]; bbox: BBox | null }>,
  kept: ReadonlySet<string>,
  drawn: ReadonlyMap<string, CadEntity>,
  tolMm = 0.05,
): number {
  if (removals.length === 0) return 0;
  const touch = (a: BBox, b: BBox, pad = 0.2) =>
    a.minX <= b.maxX + pad && b.minX <= a.maxX + pad && a.minY <= b.maxY + pad && b.minY <= a.maxY + pad;
  const removedBoxes = removals.map((r) => r.bbox).filter((b): b is BBox => b !== null);
  const ids = new Set<string>();
  for (const r of removals) for (const id of r.roots) ids.add(id);
  // Kept lines under a removed piece take part too (the copy that stays is one of the overlapping lines).
  for (const id of kept) {
    if (ids.has(id)) continue;
    const e = drawn.get(id);
    const bb = e ? entityExactBBox(e, tolMm) : null;
    if (bb && removedBoxes.some((b) => touch(b, bb))) ids.add(id);
  }
  type Cand = { id: string; pts: Point2D[]; closed: boolean; len: number; bbox: BBox; key: string };
  const cands: Cand[] = [];
  for (const id of ids) {
    const e = drawn.get(id);
    if (!e) continue;
    const sp = sampleEntityPoints(e, Math.min(0.01, tolMm));
    if (sp.pts.length < 2) continue;
    const bbox = entityExactBBox(e, tolMm);
    if (!bbox) continue;
    const len = polylinePerimeter(sp.pts, sp.closed);
    // Geometry, not id, breaks ties, so equal copies are taken in the same order whatever order they were drawn in.
    const key = `${bbox.minX.toFixed(3)},${bbox.minY.toFixed(3)},${bbox.maxX.toFixed(3)},${bbox.maxY.toFixed(3)},${sp.closed ? 1 : 0}`;
    cands.push({ id, pts: sp.pts, closed: sp.closed, len, bbox, key });
  }
  cands.sort((a, b) => b.len - a.len || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const keptCands: Cand[] = [];
  const doubles = new Set<string>();
  const covTol = Math.max(0.1, tolMm * 2);
  const onKept = (p: Point2D): boolean => {
    for (const k of keptCands) {
      if (p.x < k.bbox.minX - covTol || p.x > k.bbox.maxX + covTol || p.y < k.bbox.minY - covTol || p.y > k.bbox.maxY + covTol) continue;
      const n = k.pts.length;
      const segs = k.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) if (pointToSegDist(p, k.pts[i], k.pts[(i + 1) % n]).d <= covTol) return true;
    }
    return false;
  };
  for (const c of cands) {
    let covered = true;
    const n = c.pts.length;
    const segs = c.closed ? n : n - 1;
    for (let i = 0; i < segs && covered; i++) {
      const a = c.pts[i];
      const b = c.pts[(i + 1) % n];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        if (!onKept({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) {
          covered = false;
          break;
        }
      }
    }
    if (covered) doubles.add(c.id);
    else keptCands.push(c);
  }
  const doubleBoxes = cands.filter((c) => doubles.has(c.id)).map((c) => c.bbox);
  const partly = new Set<string>();
  for (const r of removals) {
    if (r.roots.some((id) => doubles.has(id) || partly.has(id))) continue;
    if (r.bbox && doubleBoxes.some((b) => touch(b, r.bbox!, 1e-6))) continue;
    partly.add(r.roots[0]);
  }
  return doubles.size + partly.size;
}

function joinOpenEntities(
  items: Array<{ entity: CadEntity; sourceLayer: string }>,
  tolMm: number,
  curveTolMm: number,
  closeMicroGapMm = 0,
  /** Tolerance for telling duplicate / collinear retraces apart (default `tolMm`). Laser-Heal keeps the usual join
   * distance here when its gap rule narrows `tolMm`, so the duplicates rule acts the same either way. */
  shapeTolMm?: number,
): {
  joined: Array<{ entity: CadEntity; sourceLayer: string }>;
  joinedCount: number;
  curvedSourceIds: Set<string>;
  joinedSegKinds: Map<string, JoinSegKind[]>;
  /** Output ids that really join 2+ original entities (provenance for the "Show changes" join spots). */
  joinedOutIds: Set<string>;
  /** For each new output path: the ids of the input items it is built from (Laser-Heal counts closed gaps by this). */
  joinedOutSources: Map<string, Set<string>>;
  /** A piece made by splitting an input path where another path overlaps it → the id of that input path. */
  pieceSource: Map<string, string>;
} {
  const curvedSourceIds = new Set<string>();
  const joinedSegKinds = new Map<string, JoinSegKind[]>();
  const joinedOutIds = new Set<string>();
  const joinedOutSources = new Map<string, Set<string>>();
  const shapeTol = shapeTolMm ?? tolMm;
  if (items.length < 2 || tolMm <= 0) {
    return { joined: items, joinedCount: 0, curvedSourceIds, joinedSegKinds, joinedOutIds, joinedOutSources, pieceSource: new Map() };
  }

  let used = new Uint8Array(items.length);
  const out: Array<{ entity: CadEntity; sourceLayer: string }> = [];
  const origIdByEntId = new Map<string, string>();
  const origGeoKey = new Map<string, string>();
  const joinedOrigIds = new Set<string>();

  const isNativeCurved = (e: CadEntity): boolean =>
    e.type === 'circle' ||
    e.type === 'arc' ||
    e.type === 'ellipse' ||
    e.type === 'spline' ||
    (e.type === 'polyline' && e.vertices.some((v) => Boolean(v.bulge && Math.abs(v.bulge) > 1e-6)));

  let endpoints = items.map((it) => entityEndpoints(it.entity));
  const canonicalEntityKey = (e: CadEntity, ep: { start: Point2D; end: Point2D } | null): string => {
    const f = (v: number) => (Math.abs(v) < 5e-7 ? '0.000000' : v.toFixed(6));
    if (e.type === 'line') {
      const k1 = `${f(e.p1.x)},${f(e.p1.y)}|${f(e.p2.x)},${f(e.p2.y)}`;
      const k2 = `${f(e.p2.x)},${f(e.p2.y)}|${f(e.p1.x)},${f(e.p1.y)}`;
      return `L:${k1 < k2 ? k1 : k2}`;
    }
    if (e.type === 'polyline') {
      const fwd = e.vertices.map((v) => `${f(v.x)},${f(v.y)},${f(v.bulge ?? 0)}`).join(';');
      const revVerts = reversePolylineVertices(e.vertices);
      const rev = revVerts.map((v) => `${f(v.x)},${f(v.y)},${f(v.bulge ?? 0)}`).join(';');
      return `P:${e.closed ? 1 : 0}:${fwd < rev ? fwd : rev}`;
    }
    if (e.type === 'arc') {
      return `A:${f(e.center.x)},${f(e.center.y)},${f(e.radius)},${f(e.startAngle)},${f(e.endAngle)},${e.clockwise ? 1 : 0}`;
    }
    if (e.type === 'ellipse') {
      return `E:${f(e.center.x)},${f(e.center.y)},${f(e.rx)},${f(e.ry)},${f(e.rotation)},${f(e.startAngle ?? 0)},${f(e.endAngle ?? TWO_PI)}`;
    }
    if (e.type === 'spline') {
      const fwd = e.points.map((v) => `${f(v.x)},${f(v.y)}`).join(';');
      const rev = e.points.slice().reverse().map((v) => `${f(v.x)},${f(v.y)}`).join(';');
      return `S:${e.mode ?? 'fit'}:${e.degree ?? 3}:${fwd < rev ? fwd : rev}`;
    }
    if (ep) {
      const k1 = `${f(ep.start.x)},${f(ep.start.y)}|${f(ep.end.x)},${f(ep.end.y)}`;
      const k2 = `${f(ep.end.x)},${f(ep.end.y)}|${f(ep.start.x)},${f(ep.start.y)}`;
      return `${e.type}:${k1 < k2 ? k1 : k2}`;
    }
    return `${e.type}:${e.id}`;
  };
  for (let i = 0; i < items.length; i++) {
    origGeoKey.set(items[i].entity.id, canonicalEntityKey(items[i].entity, endpoints[i]));
  }
  let vertsCache: Array<PolylineVertex[] | null> = new Array(items.length).fill(null);
  const getOpenVerts = (idx: number): PolylineVertex[] => {
    let v = vertsCache[idx];
    if (!v) {
      v = entityToOpenVertices(items[idx].entity, curveTolMm);
      vertsCache[idx] = v;
    }
    return v;
  };
  const getOpenSegKinds = (idx: number): JoinSegKind[] => {
    const e = items[idx].entity;
    const v = getOpenVerts(idx);
    const segCount = Math.max(0, v.length - 1);
    if (e.type === 'spline') return new Array(segCount).fill('spline');
    if (e.type === 'arc' || e.type === 'ellipse') return new Array(segCount).fill('exact-curve');
    if (e.type === 'polyline') {
      const kinds: JoinSegKind[] = new Array(segCount);
      for (let k = 0; k < segCount; k++) {
        kinds[k] = v[k].bulge && Math.abs(v[k].bulge!) > 1e-6 ? 'exact-curve' : 'straight';
      }
      return kinds;
    }
    return new Array(segCount).fill('straight');
  };

  // Exact analytical midpoint of a straight or bulged polyline segment (O(1), symmetric under reversal!)
  const segMidpoint = (a: PolylineVertex, b: PolylineVertex): Point2D => {
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-6) return { x: mx, y: my };
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return { x: mx + dy * bulge * 0.5, y: my - dx * bulge * 0.5 };
  };

  // Tangent of a polyline segment `a -> b` (with optional bulge on `a`) at start (`atEnd=false`) or end (`atEnd=true`).
  const segTangent = (a: PolylineVertex, b: PolylineVertex, atEnd: boolean): Point2D | null => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return null;
    const ux = dx / len;
    const uy = dy / len;
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-6) return { x: ux, y: uy };
    const theta = 2 * Math.atan(bulge) * (atEnd ? 1 : -1);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return { x: ux * c - uy * s, y: ux * s + uy * c };
  };

  // Outgoing tangent angle and signed curvature of the first non-degenerate segment of an oriented chain.
  // Positive bulge bends LEFT (+curvature); negative bulge bends RIGHT (-curvature).
  // Sorting outgoing half-edges around a vertex by `(ang ASC, curv ASC)` gives exact CCW cyclic order
  // even at tangent junctions (e.g. Norman arches or nested tangent arcs)!
  const chainStartDir = (verts: readonly PolylineVertex[]): { ang: number; curv: number } | null => {
    for (let k = 0; k < verts.length - 1; k++) {
      const a = verts[k];
      const b = verts[k + 1];
      const len = dist(a, b);
      if (len < 1e-7) continue;
      const t = segTangent(a, b, false);
      if (!t) continue;
      const bulge = a.bulge ?? 0;
      const curv = Math.abs(bulge) < 1e-6 ? 0 : (4 * bulge) / (len * (1 + bulge * bulge));
      // Canonicalize the `±π` branch cut of `atan2` so `-x`-tangent outgoing half-edges always
      // sort cleanly by `outCurv ASC` instead of splitting across opposite ends of the array!
      let ang = Math.atan2(t.y, t.x);
      if (ang <= -Math.PI + 1e-6) ang = Math.PI;
      return { ang, curv };
    }
    return null;
  };

  // Tight geometric collinear/duplicate overlap guard: rejects true collinear/duplicate retraces
  // (straight, curved, AND mixed arc+polyline/spline!) while respecting tight `tolMm` and preserving sharp acute corners!
  const isCollinearBacktrack = (
    prevA: PolylineVertex,
    prevB: PolylineVertex,
    nextA: PolylineVertex,
    nextB: PolylineVertex,
    strictExactColTol = false,
  ): boolean => {
    const bPrev = Math.abs(prevA.bulge ?? 0);
    const bNext = Math.abs(nextA.bulge ?? 0);
    if (bPrev < 1e-6 && bNext < 1e-6) {
      const tIn = segTangent(prevA, prevB, true);
      const tOut = segTangent(nextA, nextB, false);
      if (!tIn || !tOut) return false;
      const dot = tIn.x * tOut.x + tIn.y * tOut.y;
      const exactVtx = strictExactColTol && dist(prevB, nextA) <= 1e-4;
      if (exactVtx) {
        // Inside Phase-1 DCEL 2-core at an exact vertex, require true 180-deg collinear overlap
        // (`dot < 0 && |tIn × tOut| <= 1e-4`) so non-collinear sharp V-tips (even slightly bent or translated
        // to 1e11) are never misclassified as retraces!
        if (dot >= 0 || Math.abs(tIn.x * tOut.y - tIn.y * tOut.x) > 1e-4) return false;
      } else if (dot > -0.9999) {
        return false;
      }
      const colTol = exactVtx ? 1e-3 : Math.min(shapeTol * 0.5, 0.02);
      const midNext = { x: (nextA.x + nextB.x) * 0.5, y: (nextA.y + nextB.y) * 0.5 };
      const midPrev = { x: (prevA.x + prevB.x) * 0.5, y: (prevA.y + prevB.y) * 0.5 };
      return (
        (pointToSegDist(midNext, prevA, prevB).d <= colTol &&
          (pointToSegDist(nextB, prevA, prevB).d <= colTol || pointToSegDist(prevA, nextA, nextB).d <= colTol)) ||
        (pointToSegDist(midPrev, nextA, nextB).d <= colTol &&
          (pointToSegDist(prevA, nextA, nextB).d <= colTol || pointToSegDist(nextB, prevA, prevB).d <= colTol))
      );
    }
    const arcDupTol = Math.min(shapeTol, 0.05);
    if (dist(nextB, prevA) <= arcDupTol && dist(segMidpoint(prevA, prevB), segMidpoint(nextA, nextB)) <= arcDupTol) {
      return true;
    }
    const arcParams = (a: PolylineVertex, b: PolylineVertex) => {
      const bulge = a.bulge ?? 0;
      const chord = dist(a, b);
      if (Math.abs(bulge) < 1e-6 || chord < 1e-6) return null;
      const theta = 4 * Math.atan(bulge);
      const sinHalf = Math.sin(Math.abs(theta) * 0.5);
      if (sinHalf < 1e-7) return null;
      const r = chord / (2 * sinHalf);
      const ux = (b.x - a.x) / chord;
      const uy = (b.y - a.y) / chord;
      const apothem = (chord * 0.5) * ((1 - bulge * bulge) / (2 * bulge));
      const cx = (a.x + b.x) * 0.5 - uy * apothem;
      const cy = (a.y + b.y) * 0.5 + ux * apothem;
      const a0 = Math.atan2(a.y - cy, a.x - cx);
      return { cx, cy, r, a0, theta };
    };
    const ptInArcSweep = (p: Point2D, cx: number, cy: number, a0: number, theta: number): boolean => {
      let rel = Math.atan2(p.y - cy, p.x - cx) - a0;
      if (theta > 0) {
        while (rel < -1e-4) rel += TWO_PI;
        while (rel >= TWO_PI - 1e-4) rel -= TWO_PI;
        return rel >= -1e-4 && rel <= theta + 1e-4;
      }
      while (rel > 1e-4) rel -= TWO_PI;
      while (rel <= -TWO_PI + 1e-4) rel += TWO_PI;
      return rel <= 1e-4 && rel >= theta - 1e-4;
    };
    const ptOnBulgeArc = (p: Point2D, a: PolylineVertex, b: PolylineVertex): boolean => {
      const ap = arcParams(a, b);
      if (!ap) return false;
      if (Math.abs(Math.hypot(p.x - ap.cx, p.y - ap.cy) - ap.r) > arcDupTol) return false;
      return ptInArcSweep(p, ap.cx, ap.cy, ap.a0, ap.theta);
    };
    const chordInscribedOnBulgeArc = (
      sStart: PolylineVertex,
      sEnd: PolylineVertex,
      arcA: PolylineVertex,
      arcB: PolylineVertex,
      farEnd: PolylineVertex,
      otherArcEnd: PolylineVertex,
    ): boolean => {
      // If `farEnd` matches `otherArcEnd`, this single straight chord spans the entire arc (a valid D-shape /
      // circular segment whose sagitta > arcDupTol, since sagitta <= arcDupTol was already rejected above!).
      if (dist(farEnd, otherArcEnd) <= arcDupTol) return false;
      const ap = arcParams(arcA, arcB);
      if (!ap) return false;
      const chordLen = dist(sStart, sEnd);
      if (chordLen < 1e-6 || chordLen > ap.r * 0.6) return false;
      if (!ptOnBulgeArc(farEnd, arcA, arcB)) return false;
      const mid = { x: (sStart.x + sEnd.x) * 0.5, y: (sStart.y + sEnd.y) * 0.5 };
      if (!ptInArcSweep(mid, ap.cx, ap.cy, ap.a0, ap.theta)) return false;
      const expectedMidR = Math.sqrt(Math.max(0, ap.r * ap.r - (chordLen * 0.5) * (chordLen * 0.5)));
      return Math.abs(Math.hypot(mid.x - ap.cx, mid.y - ap.cy) - expectedMidR) <= arcDupTol;
    };
    const tIn = segTangent(prevA, prevB, true);
    const tOut = segTangent(nextA, nextB, false);
    if (!tIn || !tOut) return false;
    const dot = tIn.x * tOut.x + tIn.y * tOut.y;
    if (bPrev >= 1e-6 && bNext >= 1e-6) {
      if (dot <= -0.999) {
        const mPrev = segMidpoint(prevA, prevB);
        const mNext = segMidpoint(nextA, nextB);
        if (
          (ptOnBulgeArc(mPrev, nextA, nextB) && ptOnBulgeArc(prevA, nextA, nextB)) ||
          (ptOnBulgeArc(mNext, prevA, prevB) && ptOnBulgeArc(nextB, prevA, prevB))
        ) {
          return true;
        }
      }
      return false;
    }
    // Mixed (bulged, straight) or (straight, bulged): catch both fine & coarse inscribed Polyline/Spline chords
    // retracing a native Arc while preserving valid D-shapes / shallow circular segments!
    if (dot <= -0.95) {
      if (bPrev >= 1e-6 && bNext < 1e-6) {
        return chordInscribedOnBulgeArc(nextA, nextB, prevA, prevB, nextB, prevA);
      }
      if (bPrev < 1e-6 && bNext >= 1e-6) {
        return chordInscribedOnBulgeArc(prevA, prevB, nextA, nextB, prevA, nextB);
      }
    }
    return false;
  };

  // Sample closed vertex loop (last vertex repeats first) and return both signed area and sampled polygon points.
  const loopSignedAreaAndPts = (
    vertsWithClose: readonly PolylineVertex[],
  ): { signedArea: number; pts: Point2D[] } => {
    if (vertsWithClose.length < 3) return { signedArea: 0, pts: [] };
    const hasB = vertsWithClose.some((v) => v.bulge && Math.abs(v.bulge) > 1e-6);
    if (vertsWithClose.length < 4 && !hasB) return { signedArea: 0, pts: [] };
    const loopVerts = vertsWithClose.slice(0, -1);
    const pts: Point2D[] = [];
    const tol = Math.max(0.05, curveTolMm);
    for (let k = 0; k < loopVerts.length; k++) {
      const a = loopVerts[k];
      const b = loopVerts[(k + 1) % loopVerts.length];
      if (a.bulge && Math.abs(a.bulge) > 1e-6) {
        const arcPts = bulgeArcPoints(a, b, a.bulge, tol);
        for (let m = 0; m < arcPts.length - 1; m++) pts.push(arcPts[m]);
      } else {
        pts.push({ x: a.x, y: a.y });
      }
    }
    return { signedArea: pts.length >= 3 ? polygonSignedArea(pts) : 0, pts };
  };

  // Check whether two open edges sharing the same unordered endpoint cluster pair `{u, v}` are geometrically
  // identical / collinear duplicates (distinguishes duplicate straight/curved edges from distinct parallel edges
  // like 2-arc almonds, narrow slots, or 2-polyline diamonds!).
  const areParallelDuplicateEdges = (idxA: number, idxB: number): boolean => {
    const dupTol = Math.min(shapeTol, 0.05);
    const colTol = Math.min(shapeTol * 0.5, 0.02);
    const va = getOpenVerts(idxA);
    const vb = getOpenVerts(idxB);
    if (va.length === 2 && vb.length === 2) {
      const bA = Math.abs(va[0].bulge ?? 0);
      const bB = Math.abs(vb[0].bulge ?? 0);
      if (bA < 1e-6 && bB < 1e-6) {
        const mA = segMidpoint(va[0], va[1]);
        const mB = segMidpoint(vb[0], vb[1]);
        return pointToSegDist(mA, vb[0], vb[1]).d <= colTol && pointToSegDist(mB, va[0], va[1]).d <= colTol;
      }
      const fwd = dist(va[0], vb[0]) <= shapeTol && dist(va[1], vb[1]) <= shapeTol;
      const rev = dist(va[0], vb[1]) <= shapeTol && dist(va[1], vb[0]) <= shapeTol;
      if (!fwd && !rev) return false;
      const mA = segMidpoint(va[0], va[1]);
      const vbOrient = fwd ? vb : reversePolylineVertices(vb);
      const mB = segMidpoint(vbOrient[0], vbOrient[1]);
      return dist(mA, mB) <= dupTol;
    }
    const ptsA = sampleEntityPoints(items[idxA].entity, Math.min(0.01, curveTolMm)).pts;
    const ptsB = sampleEntityPoints(items[idxB].entity, Math.min(0.01, curveTolMm)).pts;
    return areCurvesGeometricallyEquivalent(ptsA, false, ptsB, false, colTol, true);
  };

  // Protect standalone near-closed single-entity loops (e.g. a square polyline with a 0.1 mm gap) from being
  // stolen into an open lollipop by a touching external stem during Phase 1 or Phase 2, UNLESS a genuine
  // connected path of non-standalone-loop open edges on the same layer bridges its start and end!
  const computeStandaloneNearClosed = (
    list: Array<{ entity: CadEntity; sourceLayer: string }>,
    eps: Array<{ start: Point2D; end: Point2D } | null>,
  ): Uint8Array => {
    const flags = new Uint8Array(list.length);
    const reserveGap = closeMicroGapMm > 0 ? closeMicroGapMm : 1e-6;
    for (let i = 0; i < list.length; i++) {
      const ep = eps[i];
      if (!ep) continue;
      const selfGap = dist(ep.start, ep.end);
      if (selfGap <= reserveGap) {
        const s = sampleEntityPoints(list[i].entity, curveTolMm);
        const perim = polylinePerimeter(s.pts, false);
        const area = s.pts.length >= 3 ? Math.abs(polygonSignedArea(s.pts)) : 0;
        const isSelfX = s.pts.length >= 4 && hasSelfIntersection(s.pts, true);
        if (s.pts.length >= 3 && perim > Math.max(selfGap * 3, 1.0) && (area > 1e-3 || isSelfX)) {
          flags[i] = 1;
        }
      }
    }
    return flags;
  };
  let isStandaloneNearClosed = computeStandaloneNearClosed(items, endpoints);

  // Reusable O(N log N) sweep-line collinear partial-overlap splitter for `line` and multi-segment open `polyline`
  // straight sub-segments on the same layer. Used first before `isBridgedByNonLoopPath` (skipping standalone
  // near-closed loops so offset near-closed squares stay intact), and again on `byLayer` if any bridged
  // near-closed loop enters Phase-1 DCEL!
  const splitTol = Math.min(tolMm, 1e-4);
  const splitCollinearOverlaps = (
    src: Array<{ entity: CadEntity; sourceLayer: string }>,
    skipFlags: Uint8Array | null,
  ): Array<{ entity: CadEntity; sourceLayer: string }> | null => {
    interface StraightSegRef {
      itemIdx: number;
      segIdx: number;
      p1: Point2D;
      p2: Point2D;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
      dx: number;
      dy: number;
      len: number;
    }
    const segsByLayer = new Map<string, StraightSegRef[]>();
    const pushSeg = (layer: string, itemIdx: number, segIdx: number, p1: Point2D, p2: Point2D) => {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      if (len <= splitTol) return;
      const ref: StraightSegRef = {
        itemIdx,
        segIdx,
        p1,
        p2,
        minX: Math.min(p1.x, p2.x) - splitTol,
        maxX: Math.max(p1.x, p2.x) + splitTol,
        minY: Math.min(p1.y, p2.y) - splitTol,
        maxY: Math.max(p1.y, p2.y) + splitTol,
        dx,
        dy,
        len,
      };
      const arr = segsByLayer.get(layer);
      if (arr) arr.push(ref);
      else segsByLayer.set(layer, [ref]);
    };
    for (let i = 0; i < src.length; i++) {
      if (skipFlags && skipFlags[i]) continue;
      const e = src[i].entity;
      const sl = src[i].sourceLayer;
      if (e.type === 'line') {
        pushSeg(sl, i, 0, e.p1, e.p2);
      } else if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
        for (let s = 0; s < e.vertices.length - 1; s++) {
          if (Math.abs(e.vertices[s].bulge ?? 0) < 1e-6) {
            pushSeg(sl, i, s, e.vertices[s], e.vertices[s + 1]);
          }
        }
      }
    }
    const segSplits = new Map<string, number[]>();
    const overlappedSegs = new Set<string>();
    const itemsToNormalize = new Set<number>();
    for (const segs of segsByLayer.values()) {
      if (segs.length < 2) continue;
      segs.sort((x, y) => x.minX - y.minX);
      const addSplit = (itemIdx: number, segIdx: number, t: number) => {
        const k = `${itemIdx}:${segIdx}`;
        let arr = segSplits.get(k);
        if (!arr) {
          arr = [];
          segSplits.set(k, arr);
        }
        arr.push(t);
        itemsToNormalize.add(itemIdx);
      };
      const checkCollinearSplit = (host: StraightSegRef, other: StraightSegRef) => {
        if (host.len <= splitTol || other.len <= splitTol) return;
        const sinAng = Math.abs(host.dx * other.dy - host.dy * other.dx) / (host.len * other.len);
        if (sinAng > 1e-5) return;
        const d1 = Math.abs(host.dx * (other.p1.y - host.p1.y) - host.dy * (other.p1.x - host.p1.x)) / host.len;
        if (d1 > splitTol) return;
        const d2 = Math.abs(host.dx * (other.p2.y - host.p1.y) - host.dy * (other.p2.x - host.p1.x)) / host.len;
        if (d2 > splitTol) return;
        const lenSq = host.len * host.len;
        const tMin = splitTol / host.len;
        const tMax = 1 - tMin;
        const t1 = ((other.p1.x - host.p1.x) * host.dx + (other.p1.y - host.p1.y) * host.dy) / lenSq;
        const t2 = ((other.p2.x - host.p1.x) * host.dx + (other.p2.y - host.p1.y) * host.dy) / lenSq;
        const ovLo = Math.max(0, Math.min(t1, t2));
        const ovHi = Math.min(1, Math.max(t1, t2));
        if (ovHi - ovLo <= tMin) return;
        const hostEnt = src[host.itemIdx].entity;
        if (hostEnt.type === 'polyline' && hostEnt.vertices.length >= 3) {
          overlappedSegs.add(`${host.itemIdx}:${host.segIdx}`);
          itemsToNormalize.add(host.itemIdx);
        }
        if (host.len > splitTol * 2) {
          if (t1 > tMin && t1 < tMax) addSplit(host.itemIdx, host.segIdx, t1);
          if (t2 > tMin && t2 < tMax) addSplit(host.itemIdx, host.segIdx, t2);
        }
      };
      for (let a = 0; a < segs.length; a++) {
        const ba = segs[a];
        for (let b = a + 1; b < segs.length; b++) {
          const bb = segs[b];
          if (bb.minX > ba.maxX) break;
          if (bb.itemIdx === ba.itemIdx) continue;
          if (bb.maxY < ba.minY || bb.minY > ba.maxY) continue;
          checkCollinearSplit(ba, bb);
          checkCollinearSplit(bb, ba);
        }
      }
    }
    if (itemsToNormalize.size === 0) return null;
    const normalized: Array<{ entity: CadEntity; sourceLayer: string }> = [];
    for (let i = 0; i < src.length; i++) {
      if (!itemsToNormalize.has(i)) {
        normalized.push(src[i]);
        continue;
      }
      const orig = src[i].entity;
      const sl = src[i].sourceLayer;
      if (orig.type === 'line') {
        const ts = segSplits.get(`${i}:0`);
        if (!ts || ts.length === 0) {
          normalized.push(src[i]);
          continue;
        }
        const len = Math.hypot(orig.p2.x - orig.p1.x, orig.p2.y - orig.p1.y);
        const tEps = splitTol / Math.max(len, 1e-6);
        ts.sort((x, y) => x - y);
        const uniqT: number[] = [];
        for (const t of ts) {
          if (uniqT.length === 0 || t - uniqT[uniqT.length - 1] > tEps) uniqT.push(t);
        }
        const pts: Point2D[] = [orig.p1];
        for (const t of uniqT) {
          pts.push({ x: orig.p1.x + (orig.p2.x - orig.p1.x) * t, y: orig.p1.y + (orig.p2.y - orig.p1.y) * t });
        }
        pts.push(orig.p2);
        const origRootId = origIdByEntId.get(orig.id) ?? orig.id;
        for (let k = 0; k < pts.length - 1; k++) {
          const newId = k === 0 ? orig.id : createId();
          origIdByEntId.set(newId, origRootId);
          normalized.push({
            entity: { ...orig, id: newId, p1: pts[k], p2: pts[k + 1] },
            sourceLayer: sl,
          });
        }
      } else if (orig.type === 'polyline' && !orig.closed && orig.vertices.length >= 2) {
        let emittedFirst = false;
        const origRootId = origIdByEntId.get(orig.id) ?? orig.id;
        const emitSubPoly = (verts: PolylineVertex[]) => {
          if (verts.length < 2) return;
          const newId = !emittedFirst ? orig.id : createId();
          origIdByEntId.set(newId, origRootId);
          normalized.push({
            entity: { ...orig, id: newId, vertices: verts, closed: false },
            sourceLayer: sl,
          });
          emittedFirst = true;
        };
        let curVerts: PolylineVertex[] = [{ ...orig.vertices[0] }];
        for (let s = 0; s < orig.vertices.length - 1; s++) {
          const v0 = orig.vertices[s];
          const v1 = orig.vertices[s + 1];
          const k = `${i}:${s}`;
          const ts = segSplits.get(k);
          const isOv = overlappedSegs.has(k);
          if ((ts && ts.length > 0) || isOv) {
            if (curVerts.length >= 2) {
              const last = curVerts[curVerts.length - 1];
              curVerts[curVerts.length - 1] = { x: last.x, y: last.y };
              emitSubPoly(curVerts);
            }
            const len = Math.hypot(v1.x - v0.x, v1.y - v0.y);
            const tEps = splitTol / Math.max(len, 1e-6);
            const uniqT: number[] = [];
            if (ts && ts.length > 0) {
              ts.sort((x, y) => x - y);
              for (const t of ts) {
                if (uniqT.length === 0 || t - uniqT[uniqT.length - 1] > tEps) uniqT.push(t);
              }
            }
            const pts: Point2D[] = [{ x: v0.x, y: v0.y }];
            for (const t of uniqT) {
              pts.push({ x: v0.x + (v1.x - v0.x) * t, y: v0.y + (v1.y - v0.y) * t });
            }
            pts.push({ x: v1.x, y: v1.y });
            for (let m = 0; m < pts.length - 1; m++) {
              emitSubPoly([{ x: pts[m].x, y: pts[m].y }, { x: pts[m + 1].x, y: pts[m + 1].y }]);
            }
            curVerts = [{ ...v1 }];
          } else {
            curVerts.push({ ...v1 });
          }
        }
        if (curVerts.length >= 2) emitSubPoly(curVerts);
      } else {
        normalized.push(src[i]);
      }
    }
    return normalized;
  };
  const preSplit = splitCollinearOverlaps(items, isStandaloneNearClosed);
  if (preSplit) {
    items = preSplit;
    used = new Uint8Array(items.length);
    endpoints = items.map((it) => entityEndpoints(it.entity));
    vertsCache = new Array(items.length).fill(null);
    isStandaloneNearClosed = computeStandaloneNearClosed(items, endpoints);
  }
  const isBridgedByNonLoopPath = (selfIdx: number): boolean => {
    const epSelf = endpoints[selfIdx]!;
    const selfGap = dist(epSelf.start, epSelf.end);
    if (selfGap <= 1e-6) return false;
    const slSelf = items[selfIdx].sourceLayer;
    const cands: number[] = [];
    for (let j = 0; j < items.length; j++) {
      if (j === selfIdx || isStandaloneNearClosed[j] || items[j].sourceLayer !== slSelf || !endpoints[j]) continue;
      cands.push(j);
    }
    if (cands.length === 0) return false;
    const visitedHalf = new Uint8Array(items.length * 2);
    const queue: Array<{ pt: Point2D; prevA: PolylineVertex; prevB: PolylineVertex; edgeIdx: number }> = [];
    for (const j of cands) {
      const epJ = endpoints[j]!;
      const dSS = dist(epSelf.start, epJ.start);
      const dSE = dist(epSelf.start, epJ.end);
      const dES = dist(epSelf.end, epJ.start);
      const dEE = dist(epSelf.end, epJ.end);
      // 1-edge direct bridge connecting start <-> end (strictly closer to each respective endpoint)
      if (
        (dSS <= tolMm && dEE <= tolMm && dSS < dES && dEE < dSE) ||
        (dSE <= tolMm && dES <= tolMm && dSE < dEE && dES < dSS)
      ) {
        return true;
      }
      // Multi-edge bridge seed (fully orientation-independent, including distance ties & short seed edges)
      const seedS = dSS <= tolMm && dSS < dES;
      const seedE = dSE <= tolMm && dSE < dEE;
      if (seedS || seedE) {
        const rawJ = getOpenVerts(j);
        if (rawJ.length < 2) continue;
        if (seedS) {
          visitedHalf[j * 2] = 1;
          queue.push({ pt: rawJ[rawJ.length - 1], prevA: rawJ[rawJ.length - 2], prevB: rawJ[rawJ.length - 1], edgeIdx: j });
        }
        if (seedE) {
          const revJ = reversePolylineVertices(rawJ);
          visitedHalf[j * 2 + 1] = 1;
          queue.push({ pt: revJ[revJ.length - 1], prevA: revJ[revJ.length - 2], prevB: revJ[revJ.length - 1], edgeIdx: j });
        }
      }
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const j of cands) {
        if (j === cur.edgeIdx) continue;
        const epJ = endpoints[j]!;
        const dS = dist(cur.pt, epJ.start);
        const dE = dist(cur.pt, epJ.end);
        if (dS > tolMm && dE > tolMm) continue;
        const rawJ = getOpenVerts(j);
        if (rawJ.length < 2) continue;
        const tryStep = (useStart: boolean): boolean => {
          const h = j * 2 + (useStart ? 0 : 1);
          if (visitedHalf[h]) return false;
          const walkJ = useStart ? rawJ : reversePolylineVertices(rawJ);
          const farPt = walkJ[walkJ.length - 1];
          const exactBridgeTol = Math.min(tolMm, 1e-4);
          // At an exact vertex-to-vertex straight junction, reject ONLY true exact 180-deg collinear retraces
          // (`|sin(theta)| <= 1e-6`), so multi-segment / collinearly subdivided sharp exact V-tips pass cleanly!
          const isExactStraightJunction =
            dist(cur.pt, walkJ[0]) <= exactBridgeTol &&
            Math.abs(cur.prevA.bulge ?? 0) < 1e-6 &&
            Math.abs(walkJ[0].bulge ?? 0) < 1e-6;
          if (isExactStraightJunction) {
            const tIn = segTangent(cur.prevA, cur.prevB, true);
            const tOut = segTangent(walkJ[0], walkJ[1], false);
            if (tIn && tOut && tIn.x * tOut.x + tIn.y * tOut.y < 0 && Math.abs(tIn.x * tOut.y - tIn.y * tOut.x) <= 1e-6) {
              return false;
            }
          } else if (isCollinearBacktrack(cur.prevA, cur.prevB, walkJ[0], walkJ[1], true)) {
            return false;
          }
          if (dist(farPt, epSelf.end) <= tolMm && dist(farPt, epSelf.end) < dist(farPt, epSelf.start)) {
            return true;
          }
          visitedHalf[h] = 1;
          queue.push({ pt: farPt, prevA: walkJ[walkJ.length - 2], prevB: farPt, edgeIdx: j });
          return false;
        };
        if (dS <= tolMm && tryStep(true)) return true;
        if (dE <= tolMm && tryStep(false)) return true;
      }
    }
    return false;
  };

  let hasBridgedStandalone = false;
  const unreserved: Array<{ entity: CadEntity; sourceLayer: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const ep = endpoints[i];
    if (!ep) {
      used[i] = 1;
      out.push(items[i]);
      continue;
    }
    if (isStandaloneNearClosed[i]) {
      if (!isBridgedByNonLoopPath(i)) {
        const selfGap = dist(ep.start, ep.end);
        used[i] = 1;
        const ent = items[i].entity;
        if (closeMicroGapMm <= 0 && selfGap <= 1e-6 && ent.type === 'polyline') {
          const verts = ent.vertices.slice();
          if (verts.length > 3 && dist(verts[0], verts[verts.length - 1]) <= 1e-5) verts.pop();
          out.push({ entity: { ...ent, vertices: verts, closed: true }, sourceLayer: items[i].sourceLayer });
        } else {
          // Defer untouched to closeMicroGaps so microGapsClosed is counted identically to standalone contours
          out.push(items[i]);
        }
        continue;
      }
      hasBridgedStandalone = true;
    }
    unreserved.push(items[i]);
  }
  // If any bridged `isStandaloneNearClosed` loop entered Phase 1, run collinear partial-overlap splitting across
  // `unreserved` so collinear overlaps along its walls are resolved cleanly before DCEL face extraction!
  if (hasBridgedStandalone && unreserved.length >= 2) {
    const bridgedSplit = splitCollinearOverlaps(unreserved, null);
    if (bridgedSplit) {
      items = bridgedSplit;
      used = new Uint8Array(items.length);
      endpoints = items.map((it) => entityEndpoints(it.entity));
      vertsCache = new Array(items.length).fill(null);
    } else {
      items = unreserved;
      used = new Uint8Array(items.length);
      endpoints = items.map((it) => entityEndpoints(it.entity));
      vertsCache = new Array(items.length).fill(null);
    }
  } else {
    items = unreserved;
    used = new Uint8Array(items.length);
    endpoints = items.map((it) => entityEndpoints(it.entity));
    vertsCache = new Array(items.length).fill(null);
  }
  const byLayer = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const sl = items[i].sourceLayer;
    const arr = byLayer.get(sl);
    if (arr) arr.push(i);
    else byLayer.set(sl, [i]);
  }

  // Track duplicate-group IDs discovered in Phase 1b so Phase 2 can NEVER fuse two known geometric duplicates
  // (e.g. mixed Arc + sampled Polyline/Bezier Spline) into a bogus self-intersecting closed hairpin!
  const dupGroupId = new Int32Array(items.length).fill(-1);

  // PHASE 1: Order-independent planar DCEL minimal-face extraction per connected 2-edge-connected component!
  // 1. Collapse geometrically identical parallel duplicates (keeping 1 canonical edge per physical curve).
  // 2. Iteratively peel degree-1 dangling stems AND Tarjan graph bridges (so stems/bridges never steal loops).
  // 3. Process each remaining 2-edge-connected component independently (dead components NEVER abort valid ones!).
  // 4. Trace DCEL half-edge faces turning sharpest-CW (`predecessor` in CCW-sorted outgoing list), decompose any
  //    vertex-pinched walks into simple sub-cycles, and emit every bounded CCW face (`signedArea > 1e-3`) plus
  //    symmetric zero-area self-intersecting bowties (repaired cleanly downstream by `repairSelfIntersections`).
  //    Shared edges between adjacent boxes are naturally traversed once per side -> BOTH boxes stay closed CUT!
  for (const [sourceLayer, layerIdxs] of byLayer.entries()) {
    const active = layerIdxs.filter((idx) => !used[idx]);
    if (active.length < 2) continue;

    // 1a. Build 2-tier exact-first vertex clusters:
    // Tier 1 merges exact CAD junctions (<= 1e-4 mm) first so fine features smaller than `tolMm`
    // (e.g. R=0.1 mm split quarter-arc end caps or 0.12 mm narrow slots under tolMm=0.15 mm) NEVER
    // falsely collapse into self-loops; Tier 2 then bridges genuinely open degree-1 gaps within `tolMm`.
    const exactTol = Math.min(tolMm, 1e-4);
    const clusterPts: Point2D[] = [];
    const edgeU = new Map<number, number>();
    const edgeV = new Map<number, number>();
    const findOrAddExact = (p: Point2D): number => {
      for (let c = 0; c < clusterPts.length; c++) {
        if (dist(clusterPts[c], p) <= exactTol) return c;
      }
      const id = clusterPts.length;
      clusterPts.push(p);
      return id;
    };
    for (const idx of active) {
      const ep = endpoints[idx]!;
      edgeU.set(idx, findOrAddExact(ep.start));
      edgeV.set(idx, findOrAddExact(ep.end));
    }
    // Track canonical snapped coordinate for any Tier-2 fuzzy-merged cluster so all half-edges meeting at a
    // bridged multi-way/T-junction share the EXACT same vertex coordinate (preventing spurious overlaps in Step 7!).
    const clusterSnapPt: Array<Point2D | null> = new Array(clusterPts.length).fill(null);
    if (tolMm > exactTol) {
      // Compute immutable Tier-1 `exactClosed[]` on the exact-tier physical 2-core:
      // 1) collapse exact-tier parallel duplicates so a duplicated open wall tip stays deg=1;
      // 2) peel exact-tier degree-1 dangling stems so stemmed fuzzy corners stay open for Tier-2 gap bridging;
      // 3) mark a Tier-1 cluster `exactClosed = 1` iff its remaining exact 2-core degree >= 2 (protecting fine
      //    exact features like R=0.1 mm split quarter-arc caps while allowing fuzzy 4-way/T-junctions to cluster!).
      const exactPairBuckets = new Map<string, number[]>();
      const exactCanonEdges: number[] = [];
      for (const idx of active) {
        const u = edgeU.get(idx)!;
        const v = edgeV.get(idx)!;
        if (u === v) continue;
        const key = u < v ? `${u}:${v}` : `${v}:${u}`;
        let bucket = exactPairBuckets.get(key);
        if (!bucket) {
          bucket = [idx];
          exactPairBuckets.set(key, bucket);
          exactCanonEdges.push(idx);
          continue;
        }
        let isDup = false;
        for (const cIdx of bucket) {
          if (areParallelDuplicateEdges(cIdx, idx)) {
            isDup = true;
            break;
          }
        }
        if (!isDup) {
          bucket.push(idx);
          exactCanonEdges.push(idx);
        }
      }
      const exactCoreEdges = new Set<number>(exactCanonEdges);
      const exactAdj = new Map<number, Set<number>>();
      for (const idx of exactCoreEdges) {
        const u = edgeU.get(idx)!;
        const v = edgeV.get(idx)!;
        if (!exactAdj.has(u)) exactAdj.set(u, new Set());
        if (!exactAdj.has(v)) exactAdj.set(v, new Set());
        exactAdj.get(u)!.add(idx);
        exactAdj.get(v)!.add(idx);
      }
      // Compute plain exact-topology 2-core (peeling ONLY exact degree-1 nodes without near-duplicate collapsing)
      // so edges belonging to an exact closed cycle (e.g. narrow 0.04 mm wedge tips or fine exact slots) are
      // NEVER falsely grouped as near-duplicate stems and peeled away!
      const exactTwoCoreEdges = new Set<number>(exactCoreEdges);
      const exactDegTmp = new Map<number, number>();
      for (const [node, inc] of exactAdj.entries()) exactDegTmp.set(node, inc.size);
      const twoCoreQueue: number[] = [];
      for (const [node, deg] of exactDegTmp.entries()) {
        if (deg === 1) twoCoreQueue.push(node);
      }
      while (twoCoreQueue.length > 0) {
        const node = twoCoreQueue.pop()!;
        if ((exactDegTmp.get(node) ?? 0) !== 1) continue;
        for (const eIdx of exactAdj.get(node) ?? []) {
          if (!exactTwoCoreEdges.has(eIdx)) continue;
          exactTwoCoreEdges.delete(eIdx);
          const u = edgeU.get(eIdx)!;
          const v = edgeV.get(eIdx)!;
          const other = u === node ? v : u;
          exactDegTmp.set(node, 0);
          const nd = (exactDegTmp.get(other) ?? 0) - 1;
          exactDegTmp.set(other, nd);
          if (nd === 1) twoCoreQueue.push(other);
        }
      }
      const isSharpExactVTipPair = (eA: number, eB: number): boolean => {
        const uA = edgeU.get(eA)!;
        const vA = edgeV.get(eA)!;
        const uB = edgeU.get(eB)!;
        const vB = edgeV.get(eB)!;
        let otherA = -1;
        let otherB = -1;
        if (uA === uB) { otherA = vA; otherB = vB; }
        else if (uA === vB) { otherA = vA; otherB = uB; }
        else if (vA === uB) { otherA = uA; otherB = vB; }
        else if (vA === vB) { otherA = uA; otherB = uB; }
        return (
          otherA >= 0 &&
          otherB >= 0 &&
          otherA !== otherB &&
          (exactAdj.get(otherA)?.size ?? 0) >= 2 &&
          (exactAdj.get(otherB)?.size ?? 0) >= 2
        );
      };
      // Group physically near-duplicate open edges (e.g. jittered double-stroked stems whose endpoints differ by
      // > exactTol but <= tolMm) so their tips cannot qualify each other as independent fuzzy neighbors during
      // Tier-1 dead-end peeling, while preserving exact closed cycles and sharp V-tip boundary wedges!
      const physDupGroup = new Map<number, number>();
      const physGroupMembers = new Map<number, number[]>();
      const physGrid = new Map<string, number[]>();
      const physCell = Math.max(tolMm * 2, 1.0);
      const edgeMid = new Map<number, Point2D>();
      for (const idx of exactCanonEdges) {
        physDupGroup.set(idx, idx);
        physGroupMembers.set(idx, [idx]);
        const ep = endpoints[idx]!;
        const mid = { x: (ep.start.x + ep.end.x) * 0.5, y: (ep.start.y + ep.end.y) * 0.5 };
        edgeMid.set(idx, mid);
        const gx = Math.floor(mid.x / physCell);
        const gy = Math.floor(mid.y / physCell);
        const key = `${gx},${gy}`;
        const cell = physGrid.get(key);
        if (cell) cell.push(idx);
        else physGrid.set(key, [idx]);
      }
      const findPhysRep = (e: number): number => {
        let r = e;
        while (physDupGroup.get(r)! !== r) r = physDupGroup.get(r)!;
        let c = e;
        while (c !== r) {
          const nxt = physDupGroup.get(c)!;
          physDupGroup.set(c, r);
          c = nxt;
        }
        return r;
      };
      for (const a of exactCanonEdges) {
        if (exactTwoCoreEdges.has(a)) continue;
        const epA = endpoints[a]!;
        const midA = edgeMid.get(a)!;
        const gx = Math.floor(midA.x / physCell);
        const gy = Math.floor(midA.y / physCell);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const cell = physGrid.get(`${gx + dx},${gy + dy}`);
            if (!cell) continue;
            for (const b of cell) {
              if (b <= a || exactTwoCoreEdges.has(b)) continue;
              const ra = findPhysRep(a);
              const rb = findPhysRep(b);
              if (ra === rb) continue;
              const epB = endpoints[b]!;
              const fwd = dist(epA.start, epB.start) <= shapeTol && dist(epA.end, epB.end) <= shapeTol;
              const rev = dist(epA.start, epB.end) <= shapeTol && dist(epA.end, epB.start) <= shapeTol;
              if (!fwd && !rev) continue;
              if (!areParallelDuplicateEdges(a, b)) continue;
              const mA = physGroupMembers.get(ra)!;
              const mB = physGroupMembers.get(rb)!;
              let sharpVConflict = false;
              for (const ea of mA) {
                for (const eb of mB) {
                  if (isSharpExactVTipPair(ea, eb)) {
                    sharpVConflict = true;
                    break;
                  }
                }
                if (sharpVConflict) break;
              }
              if (sharpVConflict) continue;
              physDupGroup.set(rb, ra);
              mA.push(...mB);
              physGroupMembers.delete(rb);
            }
          }
        }
      }
      for (const idx of exactCanonEdges) physDupGroup.set(idx, findPhysRep(idx));

      const nodeDistinctGroupInfo = (node: number): { count: number; singleGroup: number } => {
        const inc = exactAdj.get(node);
        if (!inc || inc.size === 0) return { count: 0, singleGroup: -1 };
        let g1 = -1;
        let cnt = 0;
        for (const eIdx of inc) {
          const g = physDupGroup.get(eIdx)!;
          if (g1 < 0) {
            g1 = g;
            cnt = 1;
          } else if (g !== g1) {
            cnt = 2;
            break;
          }
        }
        return { count: cnt, singleGroup: g1 };
      };

      // Peel ONLY true unbridgeable dead-end stems (tips with 1 distinct physical edge group and NO other active
      // Tier-1 cluster within `tolMm` carrying an edge from a DIFFERENT physical group), stopping immediately at
      // fuzzy gap endpoints so interior exact corners stay `exactClosed = 1` while isolated & jittered-duplicate
      // dangling stems are stripped completely before Tier-2 clustering!
      const hasFuzzyNeighborOutsideGroup = (node: number, singleGroup: number, excludeOthers: Set<number>): boolean => {
        const pt = clusterPts[node];
        for (const [c, incC] of exactAdj.entries()) {
          if (c === node || excludeOthers.has(c) || incC.size === 0) continue;
          if (dist(pt, clusterPts[c]) > tolMm) continue;
          for (const eC of incC) {
            if (physDupGroup.get(eC)! !== singleGroup) return true;
          }
        }
        return false;
      };
      let peeledExact = true;
      while (peeledExact) {
        peeledExact = false;
        for (const [node, inc] of exactAdj.entries()) {
          if (inc.size === 0) continue;
          const info = nodeDistinctGroupInfo(node);
          if (info.count === 1) {
            const incList = Array.from(inc);
            const excludeOthers = new Set<number>();
            for (const eIdx of incList) {
              const u = edgeU.get(eIdx)!;
              const v = edgeV.get(eIdx)!;
              excludeOthers.add(u === node ? v : u);
            }
            if (hasFuzzyNeighborOutsideGroup(node, info.singleGroup, excludeOthers)) continue;
            for (const eIdx of incList) {
              const u = edgeU.get(eIdx)!;
              const v = edgeV.get(eIdx)!;
              const other = u === node ? v : u;
              inc.delete(eIdx);
              exactAdj.get(other)?.delete(eIdx);
              exactCoreEdges.delete(eIdx);
            }
            peeledExact = true;
          }
        }
      }

      const coreNodes = new Uint8Array(clusterPts.length);
      const exactClosed = new Uint8Array(clusterPts.length);
      const exactAnchor: Array<Point2D | null> = new Array(clusterPts.length).fill(null);
      const nodeExactDeg = new Int32Array(clusterPts.length);
      for (const [node, inc] of exactAdj.entries()) {
        if (inc.size >= 1) {
          coreNodes[node] = 1;
          const groups = new Set<number>();
          for (const eIdx of inc) groups.add(physDupGroup.get(eIdx)!);
          nodeExactDeg[node] = groups.size;
          if (groups.size >= 2) {
            exactClosed[node] = 1;
            exactAnchor[node] = clusterPts[node];
          }
        }
      }

      // Classify whether each open tip is branch-rooted (walking along `deg === 2` reaches a `deg >= 3` branch
      // vertex rather than another open tip, e.g. an attached dangling stem or internal rib)
      const isBranchRootedTip = new Uint8Array(clusterPts.length);
      for (let c = 0; c < clusterPts.length; c++) {
        if (!coreNodes[c] || exactClosed[c]) continue;
        let prev = -1;
        let cur = c;
        const limit = exactAdj.size + 1;
        for (let step = 0; step < limit; step++) {
          if (cur !== c) {
            if (nodeExactDeg[cur] >= 3) {
              isBranchRootedTip[c] = 1;
              break;
            }
            if (nodeExactDeg[cur] !== 2) break;
          }
          let nextNode = -1;
          for (const eIdx of exactAdj.get(cur) ?? []) {
            const u = edgeU.get(eIdx)!;
            const v = edgeV.get(eIdx)!;
            const nb = u === cur ? v : u;
            if (nb !== prev) {
              nextNode = nb;
              break;
            }
          }
          if (nextNode < 0) break;
          prev = cur;
          cur = nextNode;
        }
      }

      // Compute exact connected components & per-component distinct physical open-tip end counts on `exactCoreEdges`.
      // Two open tips in a component belong to the same physical tip class ONLY if they share the same `physDupGroup`,
      // lie within `tolMm` of each other, and are NOT opposite endpoints of the same edge — so an isolated single-edge
      // segment gets `compOpenCount = 2` while jittered duplicate tips of an attached stem get `compOpenCount = 1`!
      const compId = new Int32Array(clusterPts.length).fill(-1);
      const compOpenCount: number[] = [];
      const openTipClassId = new Int32Array(clusterPts.length).fill(-1);
      let nextTipClass = 0;
      let nextComp = 0;
      const nodesShareEdge = (a: number, b: number): boolean => {
        for (const eIdx of exactAdj.get(a) ?? []) {
          const u = edgeU.get(eIdx)!;
          const v = edgeV.get(eIdx)!;
          if ((u === a && v === b) || (u === b && v === a)) return true;
        }
        return false;
      };
      for (let c = 0; c < clusterPts.length; c++) {
        if (!coreNodes[c] || compId[c] >= 0) continue;
        const cid = nextComp++;
        const compOpenNodes: number[] = [];
        const cq: number[] = [c];
        compId[c] = cid;
        while (cq.length > 0) {
          const cur = cq.shift()!;
          if (!exactClosed[cur]) compOpenNodes.push(cur);
          for (const eIdx of exactAdj.get(cur) ?? []) {
            const u = edgeU.get(eIdx)!;
            const v = edgeV.get(eIdx)!;
            const nxt = u === cur ? v : u;
            if (compId[nxt] < 0) {
              compId[nxt] = cid;
              cq.push(nxt);
            }
          }
        }
        const classReps: Array<{ node: number; group: number; classId: number }> = [];
        for (const u of compOpenNodes) {
          const gU = nodeDistinctGroupInfo(u).singleGroup;
          let matched = -1;
          for (const rep of classReps) {
            if (rep.group === gU && dist(clusterPts[u], clusterPts[rep.node]) <= tolMm && !nodesShareEdge(u, rep.node)) {
              matched = rep.classId;
              break;
            }
          }
          if (matched >= 0) {
            openTipClassId[u] = matched;
          } else {
            const tc = nextTipClass++;
            openTipClassId[u] = tc;
            classReps.push({ node: u, group: gU, classId: tc });
          }
        }
        compOpenCount.push(classReps.length);
      }
      const openTipClassClosed = new Uint8Array(nextTipClass);

      // Union-Find over Tier-1 component IDs tracking live merged connected components during Tier-2 clustering
      const mergedCompParent = Array.from({ length: nextComp }, (_, i) => i);
      const findMergedComp = (c: number): number => {
        while (mergedCompParent[c] !== c) {
          mergedCompParent[c] = mergedCompParent[mergedCompParent[c]];
          c = mergedCompParent[c];
        }
        return c;
      };
      const unionMergedComps = (c1: number, c2: number): void => {
        const r1 = findMergedComp(c1);
        const r2 = findMergedComp(c2);
        if (r1 !== r2) mergedCompParent[r1] = r2;
      };

      // Check whether walking from an open tip along unbranched `deg === 2` vertices in `exactCoreEdges`
      // directly reaches `targetExact` (protecting adjacent micro-notches & split-arc fillets from pinch-off!).
      const sameDeg2Chain = (openTip: number, targetExact: number): boolean => {
        let prev = -1;
        let cur = openTip;
        const limit = exactAdj.size + 1;
        for (let step = 0; step < limit; step++) {
          if (cur !== openTip) {
            if (cur === targetExact) return true;
            if (nodeExactDeg[cur] !== 2) return false;
          }
          let nextNode = -1;
          for (const eIdx of exactAdj.get(cur) ?? []) {
            const u = edgeU.get(eIdx)!;
            const v = edgeV.get(eIdx)!;
            const nb = u === cur ? v : u;
            if (nb !== prev) {
              nextNode = nb;
              break;
            }
          }
          if (nextNode < 0) return false;
          prev = cur;
          cur = nextNode;
        }
        return false;
      };

      const chordCrossesExactNode = (fuzzyPts: Point2D[], exNode: number): boolean => {
        const exPt = clusterPts[exNode];
        for (let i = 0; i < fuzzyPts.length; i++) {
          for (let j = i + 1; j < fuzzyPts.length; j++) {
            const pa = fuzzyPts[i];
            const pb = fuzzyPts[j];
            if (pointToSegDist(exPt, pa, pb).d <= exactTol) return true;
            for (const eIdx of exactAdj.get(exNode) ?? []) {
              const p1 = clusterPts[edgeU.get(eIdx)!];
              const p2 = clusterPts[edgeV.get(eIdx)!];
              if (segIntersectPoint(pa, pb, p1, p2)) return true;
            }
          }
        }
        return false;
      };

      // Geometric multi-rib T-junction check: allow an already-closed fuzzy cluster to snap onto an `exactClosed`
      // vertex without chord crossing ONLY when `exNode` is a collinear 180-deg wall split vertex AND every open tip
      // in the fuzzy cluster is ALREADY connected into the same live merged component as `exNode` (supporting both
      // attached and exploded V-brace ribs while NEVER welding separate rotated parts!) and approaches non-parallel
      // INTO the wall toward `exNode`!
      const isCollinearSplitWithInboundRibs = (exNode: number, fzOpenTips: number[]): boolean => {
        if (nodeExactDeg[exNode] !== 2 || fzOpenTips.length < 2) return false;
        const exMc = findMergedComp(compId[exNode]);
        const exDirs: Array<{ x: number; y: number }> = [];
        const seenG = new Set<number>();
        const exPt = clusterPts[exNode];
        for (const eIdx of exactAdj.get(exNode) ?? []) {
          const g = physDupGroup.get(eIdx)!;
          if (seenG.has(g)) continue;
          seenG.add(g);
          const raw = getOpenVerts(eIdx);
          if (raw.length < 2) return false;
          const u = edgeU.get(eIdx)!;
          const oriented = u === exNode ? raw : reversePolylineVertices(raw);
          const t = segTangent(oriented[0], oriented[1], false);
          if (!t) return false;
          exDirs.push(t);
        }
        if (exDirs.length !== 2) return false;
        if (exDirs[0].x * exDirs[1].x + exDirs[0].y * exDirs[1].y > -0.995) return false;
        const wallDir = exDirs[0];
        for (const tip of fzOpenTips) {
          if (findMergedComp(compId[tip]) !== exMc) return false;
          const tipPt = clusterPts[tip];
          const toX = exPt.x - tipPt.x;
          const toY = exPt.y - tipPt.y;
          const toLen = Math.hypot(toX, toY);
          if (toLen < 1e-9) continue;
          const ux = toX / toLen;
          const uy = toY / toLen;
          const inc = exactAdj.get(tip);
          if (!inc || inc.size === 0) return false;
          const eIdx = inc.values().next().value!;
          const raw = getOpenVerts(eIdx);
          if (raw.length < 2) return false;
          const v = edgeV.get(eIdx)!;
          const arriving = v === tip ? raw : reversePolylineVertices(raw);
          const ribIn = segTangent(arriving[arriving.length - 2], arriving[arriving.length - 1], true);
          if (!ribIn) return false;
          const crossWall = Math.abs(wallDir.x * ribIn.y - wallDir.y * ribIn.x);
          const towardEx = ribIn.x * ux + ribIn.y * uy;
          if (crossWall <= 0.25 || towardEx <= 0.25) return false;
        }
        return true;
      };

      const parent = Array.from({ length: clusterPts.length }, (_, i) => i);
      const clusterMembers: Point2D[][] = clusterPts.map((pt) => [pt]);
      const clusterPhysGroups: Array<Set<number>> = Array.from({ length: clusterPts.length }, (_, i) => {
        const gs = new Set<number>();
        for (const eIdx of exactAdj.get(i) ?? []) gs.add(physDupGroup.get(eIdx)!);
        return gs;
      });
      const clusterCompIds: Array<Set<number>> = Array.from({ length: clusterPts.length }, (_, i) =>
        compId[i] >= 0 ? new Set([compId[i]]) : new Set(),
      );
      const clusterOpenTips: number[][] = Array.from({ length: clusterPts.length }, (_, i) =>
        coreNodes[i] && !exactClosed[i] ? [i] : [],
      );
      const clusterExactNodes: number[][] = Array.from({ length: clusterPts.length }, (_, i) =>
        exactClosed[i] ? [i] : [],
      );
      const findRoot = (x: number): number => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };
      const clusterMergedComp = (r: number): number => {
        for (const cid of clusterCompIds[r]) return findMergedComp(cid);
        return -1;
      };
      // Build edge-pair set from remaining core edges so fuzzy merging never collapses a core edge into a self-loop
      const activePairs = new Set<string>();
      const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
      for (const idx of exactCoreEdges) {
        const u = edgeU.get(idx)!;
        const v = edgeV.get(idx)!;
        if (u !== v) activePairs.add(pairKey(u, v));
      }
      // Consider only remaining core Tier-1 cluster pairs within `tolMm`, merging whenever at least one side
      // is NOT already exact-closed, no core edge collapses into a self-loop, and diameter <= `tolMm`!
      const merges: Array<{ a: number; b: number; d: number; prio: number; k0: number; k1: number; k2: number; k3: number }> = [];
      for (let a = 0; a < clusterPts.length; a++) {
        if (!coreNodes[a]) continue;
        for (let b = a + 1; b < clusterPts.length; b++) {
          if (!coreNodes[b]) continue;
          if (exactClosed[a] && exactClosed[b]) continue;
          const d = dist(clusterPts[a], clusterPts[b]);
          if (d > tolMm) continue;
          let prio = 3;
          if (!exactClosed[a] && !exactClosed[b]) {
            if (compId[a] === compId[b]) {
              prio = 0; // Same-component open+open gap (highest priority!)
            } else if (
              compOpenCount[compId[a]] >= 2 &&
              compOpenCount[compId[b]] >= 2 &&
              !isBranchRootedTip[a] &&
              !isBranchRootedTip[b]
            ) {
              prio = 1; // Multi-gap non-branch-rooted cross-component open+open (exploded grids & multi-gap contours!)
            } else {
              prio = 2; // Branch-rooted or solo-tip cross-component open+open (attached dangling stems / T-frames)
            }
          }
          const pa = clusterPts[a];
          const pb = clusterPts[b];
          const aFirst = pa.x < pb.x - 1e-9 || (Math.abs(pa.x - pb.x) <= 1e-9 && pa.y <= pb.y);
          const pLo = aFirst ? pa : pb;
          const pHi = aFirst ? pb : pa;
          merges.push({ a, b, d, prio, k0: pLo.x, k1: pLo.y, k2: pHi.x, k3: pHi.y });
        }
      }
      merges.sort((x, y) => {
        if (x.prio !== y.prio) return x.prio - y.prio;
        if (Math.abs(x.d - y.d) > 1e-9) return x.d - y.d;
        if (Math.abs(x.k0 - y.k0) > 1e-9) return x.k0 - y.k0;
        if (Math.abs(x.k1 - y.k1) > 1e-9) return x.k1 - y.k1;
        if (Math.abs(x.k2 - y.k2) > 1e-9) return x.k2 - y.k2;
        return x.k3 - y.k3;
      });
      // General N-component cycle check for cross-component solo stems (`mcStem !== mcTarget`):
      // returns true iff the multigraph of currently valid cross-component candidate merges contains
      // a simple component path from `mcStem` to `mcTarget` that leaves `mcStem` at a distinct junction
      // (`rFrom !== stemR`), enters `mcTarget` at a distinct junction (`rTo !== targetR`), never reuses an
      // entry junction on an intermediate component, and uses strictly disjoint unclosed `openTipClassId` sets!
      // Any N-component closed ring (2-box, 3-box, 4-box, loose-bar rings, etc.) has an alternate path and closes
      // cleanly, while any solo stem, open chain, or tree of stems pointing at separate boxes stays blocked!
      const hasAlternateComponentPath = (stemR: number, targetR: number, allowEmptyBase = false): boolean => {
        const mcStem = clusterMergedComp(stemR);
        const mcTarget = clusterMergedComp(targetR);
        if (mcStem < 0 || mcTarget < 0 || mcStem === mcTarget) return false;
        const baseTipClasses = new Set<number>();
        for (const tip of clusterOpenTips[stemR]) {
          const tc = openTipClassId[tip];
          if (tc >= 0 && !openTipClassClosed[tc]) baseTipClasses.add(tc);
        }
        for (const tip of clusterOpenTips[targetR]) {
          const tc = openTipClassId[tip];
          if (tc >= 0 && !openTipClassClosed[tc]) baseTipClasses.add(tc);
        }
        if (!allowEmptyBase && baseTipClasses.size === 0) return false;

        interface CompEdge {
          toMc: number;
          rFrom: number;
          rTo: number;
          tipClasses: number[];
        }
        const compAdj = new Map<number, CompEdge[]>();
        const seenRootPair = new Set<string>();
        const addEdge = (fromMc: number, toMc: number, rFrom: number, rTo: number, tipClasses: number[]) => {
          let list = compAdj.get(fromMc);
          if (!list) {
            list = [];
            compAdj.set(fromMc, list);
          }
          list.push({ toMc, rFrom, rTo, tipClasses });
        };

        for (const cand of merges) {
          const r1 = findRoot(cand.a);
          const r2 = findRoot(cand.b);
          if (r1 === r2) continue;
          if (exactClosed[r1] && exactClosed[r2]) continue;
          const rk = pairKey(r1, r2);
          if (seenRootPair.has(rk) || activePairs.has(rk)) continue;
          seenRootPair.add(rk);
          const m1 = clusterMergedComp(r1);
          const m2 = clusterMergedComp(r2);
          if (m1 < 0 || m2 < 0 || m1 === m2) continue;
          if ((r1 === stemR && r2 === targetR) || (r1 === targetR && r2 === stemR)) continue;
          let okDiam = true;
          for (const pa of clusterMembers[r1]) {
            for (const pb of clusterMembers[r2]) {
              if (dist(pa, pb) > tolMm) {
                okDiam = false;
                break;
              }
            }
            if (!okDiam) break;
          }
          if (!okDiam) continue;
          const tcSet = new Set<number>();
          let overlapsBase = false;
          for (const tip of clusterOpenTips[r1]) {
            const tc = openTipClassId[tip];
            if (tc >= 0 && !openTipClassClosed[tc]) {
              if (baseTipClasses.has(tc)) {
                overlapsBase = true;
                break;
              }
              tcSet.add(tc);
            }
          }
          if (overlapsBase) continue;
          for (const tip of clusterOpenTips[r2]) {
            const tc = openTipClassId[tip];
            if (tc >= 0 && !openTipClassClosed[tc]) {
              if (baseTipClasses.has(tc)) {
                overlapsBase = true;
                break;
              }
              tcSet.add(tc);
            }
          }
          if (overlapsBase || tcSet.size === 0) continue;
          const tipClasses = Array.from(tcSet);
          addEdge(m1, m2, r1, r2, tipClasses);
          addEdge(m2, m1, r2, r1, tipClasses);
        }

        if (!compAdj.has(mcStem) || !compAdj.has(mcTarget)) return false;

        const visitedComps = new Set<number>([mcStem]);
        const usedTipClasses = new Set<number>(baseTipClasses);
        let visits = 0;
        const MAX_VISITS = 2048;
        const dfs = (curMc: number, enteredAt: number): boolean => {
          if (++visits > MAX_VISITS) return false;
          const edges = compAdj.get(curMc);
          if (!edges) return false;
          for (const e of edges) {
            if (e.rFrom === enteredAt) continue;
            if (e.toMc === mcTarget && e.rTo === targetR) continue;
            if (visitedComps.has(e.toMc)) continue;
            let conflict = false;
            for (const tc of e.tipClasses) {
              if (usedTipClasses.has(tc)) {
                conflict = true;
                break;
              }
            }
            if (conflict) continue;
            if (e.toMc === mcTarget) return true;
            visitedComps.add(e.toMc);
            for (const tc of e.tipClasses) usedTipClasses.add(tc);
            if (dfs(e.toMc, e.rTo)) return true;
            for (const tc of e.tipClasses) usedTipClasses.delete(tc);
            visitedComps.delete(e.toMc);
          }
          return false;
        };
        return dfs(mcStem, stemR);
      };
      const isCrossCompSoloStem = (stemR: number, targetR: number): boolean => {
        if (exactClosed[stemR] || clusterPhysGroups[stemR].size !== 1 || clusterOpenTips[stemR].length === 0) return false;
        const tip = clusterOpenTips[stemR][0];
        if (!isBranchRootedTip[tip]) return false;
        const mcStem = clusterMergedComp(stemR);
        const mcTarget = clusterMergedComp(targetR);
        if (mcStem < 0 || mcTarget < 0 || mcStem === mcTarget) return false;
        return !hasAlternateComponentPath(stemR, targetR);
      };
      const tryExecuteMerge = (m: (typeof merges)[number], prio3Stage: 0 | 1 | 2): boolean => {
        const ra = findRoot(m.a);
        const rb = findRoot(m.b);
        if (ra === rb) return false;
        if (exactClosed[ra] && exactClosed[rb]) return false;
        if (activePairs.has(pairKey(ra, rb))) return false;
        if (prio3Stage > 0 && exactClosed[ra] !== exactClosed[rb]) {
          const fzR = exactClosed[ra] ? rb : ra;
          if (prio3Stage === 1 && clusterPhysGroups[fzR].size >= 2) return false;
          if (prio3Stage === 2 && clusterPhysGroups[fzR].size < 2) return false;
        }
        // Block a branch-rooted dangling stem from merging into an already-closed cluster on a DIFFERENT merged
        // component unless there exist >= 2 symmetric independent cut-crossing bridges between those two components!
        if (clusterPhysGroups[rb].size >= 2 && isCrossCompSoloStem(ra, rb)) return false;
        if (clusterPhysGroups[ra].size >= 2 && isCrossCompSoloStem(rb, ra)) return false;
        // Block an already-closed fuzzy cluster (clusterPhysGroups.size >= 2) from being swallowed into a nearby
        // `exactClosed` vertex UNLESS a fuzzy chord crosses the exact node OR `exNode` is a 180-deg straight wall
        // split vertex with same-merged-component inbound ribs!
        if (exactClosed[ra] !== exactClosed[rb]) {
          const exR = exactClosed[ra] ? ra : rb;
          const fzR = exactClosed[ra] ? rb : ra;
          if (clusterPhysGroups[fzR].size >= 2) {
            let blockedByDeg2Chain = false;
            for (const tip of clusterOpenTips[fzR]) {
              for (const exNode of clusterExactNodes[exR]) {
                if (sameDeg2Chain(tip, exNode)) {
                  blockedByDeg2Chain = true;
                  break;
                }
              }
              if (blockedByDeg2Chain) break;
            }
            if (blockedByDeg2Chain) return false;
            let allowedJunction = false;
            const isConvergingBranchRibsToExactCorner = (exNode: number, fzOpenTips: number[]): boolean => {
              if (fzOpenTips.length < 2) return false;
              const exPt = clusterPts[exNode];
              const exMc = findMergedComp(compId[exNode]);
              const tier1Comps = new Set<number>();
              let allSameMergedComp = true;
              for (const tip of fzOpenTips) {
                if (!isBranchRootedTip[tip]) return false;
                tier1Comps.add(compId[tip]);
                if (findMergedComp(compId[tip]) !== exMc) allSameMergedComp = false;
              }
              if (!allSameMergedComp && tier1Comps.size < 2) return false;
              const inSameAssembly = allSameMergedComp || hasAlternateComponentPath(fzR, exR, true);
              const perpTol = Math.min(tolMm * 0.1, 0.01);
              for (const tip of fzOpenTips) {
                const tipPt = clusterPts[tip];
                const toX = exPt.x - tipPt.x;
                const toY = exPt.y - tipPt.y;
                const toLen = Math.hypot(toX, toY);
                if (toLen < 1e-9) continue;
                const inc = exactAdj.get(tip);
                if (!inc || inc.size === 0) return false;
                const eIdx = inc.values().next().value!;
                const raw = getOpenVerts(eIdx);
                if (raw.length < 2) return false;
                const v = edgeV.get(eIdx)!;
                const arriving = v === tip ? raw : reversePolylineVertices(raw);
                const ribIn = segTangent(arriving[arriving.length - 2], arriving[arriving.length - 1], true);
                if (!ribIn) return false;
                const towardEx = ribIn.x * (toX / toLen) + ribIn.y * (toY / toLen);
                if (inSameAssembly) {
                  if (towardEx <= 0.7) return false;
                } else {
                  // Cross-component snap into an unconnected exact corner: require every converging rib to aim
                  // strictly along its own line directly through `exPt` so separate nearby 2-part assemblies
                  // can NEVER be yanked onto an unrelated closed part!
                  const perpToEx = Math.abs(ribIn.x * toY - ribIn.y * toX);
                  if (towardEx <= 0.98 || perpToEx > perpTol) return false;
                }
              }
              return true;
            };
            for (const exNode of clusterExactNodes[exR]) {
              if (
                chordCrossesExactNode(clusterMembers[fzR], exNode) ||
                isCollinearSplitWithInboundRibs(exNode, clusterOpenTips[fzR]) ||
                isConvergingBranchRibsToExactCorner(exNode, clusterOpenTips[fzR])
              ) {
                allowedJunction = true;
                break;
              }
            }
            if (!allowedJunction) return false;
          }
        }
        // Strict cluster-diameter guard: every point in `ra` must stay within `tolMm` of every point in `rb`
        for (const pa of clusterMembers[ra]) {
          for (const pb of clusterMembers[rb]) {
            if (dist(pa, pb) > tolMm) return false;
          }
        }
        // Merge `ra` into `rb`
        const mcA = clusterMergedComp(ra);
        const mcB = clusterMergedComp(rb);
        if (mcA >= 0 && mcB >= 0) unionMergedComps(mcA, mcB);
        parent[ra] = rb;
        exactClosed[rb] = exactClosed[ra] | exactClosed[rb];
        for (const g of clusterPhysGroups[ra]) clusterPhysGroups[rb].add(g);
        for (const cid of clusterCompIds[ra]) clusterCompIds[rb].add(cid);
        clusterOpenTips[rb].push(...clusterOpenTips[ra]);
        clusterOpenTips[ra] = [];
        clusterExactNodes[rb].push(...clusterExactNodes[ra]);
        clusterExactNodes[ra] = [];
        if (!exactAnchor[rb] && exactAnchor[ra]) exactAnchor[rb] = exactAnchor[ra];
        clusterMembers[rb].push(...clusterMembers[ra]);
        clusterMembers[ra] = [];
        if (clusterPhysGroups[rb].size >= 2) {
          for (const tip of clusterOpenTips[rb]) {
            const tc = openTipClassId[tip];
            if (tc >= 0 && !openTipClassClosed[tc]) {
              openTipClassClosed[tc] = 1;
            }
          }
        }
        for (const idx of exactCoreEdges) {
          const ru = findRoot(edgeU.get(idx)!);
          const rv = findRoot(edgeV.get(idx)!);
          if (ru !== rv) activePairs.add(pairKey(ru, rv));
        }
        return true;
      };
      // Outer fixed-point loop preserving strict pass precedence (Pass 0 > Pass 1 > Pass 2):
      // Whenever a Pass 1 or Pass 2 merge succeeds (potentially unifying two components), restart from Pass 0
      // so any newly unlocked earlier-pass merge is executed before lower-precedence merges!
      // Termination is guaranteed in <= clusterPts.length - 1 iterations since each true merge decreases root count by 1.
      let anyProgressed = true;
      while (anyProgressed) {
        anyProgressed = false;
        // Pass 0: fixed-point over all open+open merges (prio 0, 1, 2)
        let p0 = true;
        while (p0) {
          p0 = false;
          for (const m of merges) {
            if (m.prio < 3 && tryExecuteMerge(m, 0)) {
              p0 = true;
              anyProgressed = true;
            }
          }
        }
        // Pass 1 of prio 3: single-group open -> exact merges; restart from Pass 0 on first success
        let p1Hit = false;
        for (const m of merges) {
          if (m.prio === 3 && tryExecuteMerge(m, 1)) {
            p1Hit = true;
            anyProgressed = true;
            break;
          }
        }
        if (p1Hit) continue;
        // Pass 2 of prio 3: already-closed fuzzy -> exact merges; restart from Pass 0 on first success
        for (const m of merges) {
          if (m.prio === 3 && tryExecuteMerge(m, 2)) {
            anyProgressed = true;
            break;
          }
        }
      }
      for (let c = 0; c < clusterPts.length; c++) {
        if (parent[c] === c && clusterMembers[c].length > 1) {
          if (exactAnchor[c]) {
            clusterSnapPt[c] = exactAnchor[c];
          } else {
            let sx = 0;
            let sy = 0;
            for (const pt of clusterMembers[c]) {
              sx += pt.x;
              sy += pt.y;
            }
            clusterSnapPt[c] = { x: sx / clusterMembers[c].length, y: sy / clusterMembers[c].length };
          }
        }
      }
      for (const idx of active) {
        edgeU.set(idx, findRoot(edgeU.get(idx)!));
        edgeV.set(idx, findRoot(edgeV.get(idx)!));
      }
    }
    const nonSelfEdges: number[] = [];
    for (const idx of active) {
      if (edgeU.get(idx)! !== edgeV.get(idx)!) nonSelfEdges.push(idx);
    }
    if (nonSelfEdges.length < 2) continue;

    // 1b. Collapse geometrically identical parallel edges into canonical representatives
    const pairBuckets = new Map<string, number[]>();
    const canonicalEdges: number[] = [];
    const parallelDups = new Map<number, number[]>();
    for (const idx of nonSelfEdges) {
      const u = edgeU.get(idx)!;
      const v = edgeV.get(idx)!;
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      let bucket = pairBuckets.get(key);
      if (!bucket) {
        bucket = [idx];
        pairBuckets.set(key, bucket);
        canonicalEdges.push(idx);
        continue;
      }
      let matchedCanon = -1;
      for (const cIdx of bucket) {
        if (areParallelDuplicateEdges(cIdx, idx)) {
          matchedCanon = cIdx;
          break;
        }
      }
      if (matchedCanon >= 0) {
        dupGroupId[matchedCanon] = matchedCanon;
        dupGroupId[idx] = matchedCanon;
        let dList = parallelDups.get(matchedCanon);
        if (!dList) {
          dList = [];
          parallelDups.set(matchedCanon, dList);
        }
        dList.push(idx);
      } else {
        bucket.push(idx);
        canonicalEdges.push(idx);
      }
    }

    // 1c. Iteratively peel degree-1 edges and Tarjan graph bridges (multiedge-safe via parent edge ID!)
    const inCore = new Set<number>(canonicalEdges);
    let reduced = true;
    while (reduced && inCore.size >= 2) {
      reduced = false;
      // Degree-1 peeling
      const deg = new Map<number, number>();
      for (const idx of inCore) {
        const u = edgeU.get(idx)!;
        const v = edgeV.get(idx)!;
        deg.set(u, (deg.get(u) ?? 0) + 1);
        deg.set(v, (deg.get(v) ?? 0) + 1);
      }
      let degPeeled = true;
      while (degPeeled) {
        degPeeled = false;
        for (const idx of Array.from(inCore)) {
          const u = edgeU.get(idx)!;
          const v = edgeV.get(idx)!;
          if ((deg.get(u) ?? 0) < 2 || (deg.get(v) ?? 0) < 2) {
            inCore.delete(idx);
            deg.set(u, (deg.get(u) ?? 0) - 1);
            deg.set(v, (deg.get(v) ?? 0) - 1);
            degPeeled = true;
            reduced = true;
          }
        }
      }
      if (inCore.size < 2) break;

      // Iterative Tarjan bridge finder on remaining `inCore` edges (parent tracked by edge ID for 2-arc almonds!)
      const bAdj = new Map<number, Array<{ to: number; eIdx: number }>>();
      for (const idx of inCore) {
        const u = edgeU.get(idx)!;
        const v = edgeV.get(idx)!;
        if (!bAdj.has(u)) bAdj.set(u, []);
        if (!bAdj.has(v)) bAdj.set(v, []);
        bAdj.get(u)!.push({ to: v, eIdx: idx });
        bAdj.get(v)!.push({ to: u, eIdx: idx });
      }
      const disc = new Map<number, number>();
      const low = new Map<number, number>();
      const bridges: number[] = [];
      let timer = 0;
      for (const startNode of bAdj.keys()) {
        if (disc.has(startNode)) continue;
        // Explicit stack frames: { node, parentEdge, nextChildIdx }
        const stack: Array<{ node: number; parentEdge: number; childPos: number }> = [
          { node: startNode, parentEdge: -1, childPos: 0 },
        ];
        disc.set(startNode, timer);
        low.set(startNode, timer);
        timer++;
        while (stack.length > 0) {
          const frame = stack[stack.length - 1];
          const nbrs = bAdj.get(frame.node) ?? [];
          if (frame.childPos < nbrs.length) {
            const { to, eIdx } = nbrs[frame.childPos++];
            if (eIdx === frame.parentEdge) continue;
            if (!disc.has(to)) {
              disc.set(to, timer);
              low.set(to, timer);
              timer++;
              stack.push({ node: to, parentEdge: eIdx, childPos: 0 });
            } else {
              const curLow = low.get(frame.node)!;
              const toDisc = disc.get(to)!;
              if (toDisc < curLow) low.set(frame.node, toDisc);
            }
          } else {
            stack.pop();
            if (stack.length > 0) {
              const parent = stack[stack.length - 1];
              const childLow = low.get(frame.node)!;
              const parentDisc = disc.get(parent.node)!;
              if (childLow < low.get(parent.node)!) low.set(parent.node, childLow);
              if (childLow > parentDisc) bridges.push(frame.parentEdge);
            }
          }
        }
      }
      if (bridges.length > 0) {
        for (const bIdx of bridges) inCore.delete(bIdx);
        reduced = true;
      }
    }
    if (inCore.size < 2) continue;

    // 1d. Decompose `inCore` into independent connected components via BFS
    const coreNodeAdj = new Map<number, number[]>();
    for (const idx of inCore) {
      const u = edgeU.get(idx)!;
      const v = edgeV.get(idx)!;
      if (!coreNodeAdj.has(u)) coreNodeAdj.set(u, []);
      if (!coreNodeAdj.has(v)) coreNodeAdj.set(v, []);
      coreNodeAdj.get(u)!.push(idx);
      coreNodeAdj.get(v)!.push(idx);
    }
    const visitedCoreEdge = new Set<number>();
    const components: number[][] = [];
    for (const seedEdge of inCore) {
      if (visitedCoreEdge.has(seedEdge)) continue;
      const comp: number[] = [];
      const q: number[] = [seedEdge];
      visitedCoreEdge.add(seedEdge);
      while (q.length > 0) {
        const cur = q.shift()!;
        comp.push(cur);
        for (const node of [edgeU.get(cur)!, edgeV.get(cur)!]) {
          for (const nbEdge of coreNodeAdj.get(node) ?? []) {
            if (!visitedCoreEdge.has(nbEdge)) {
              visitedCoreEdge.add(nbEdge);
              q.push(nbEdge);
            }
          }
        }
      }
      if (comp.length >= 2) components.push(comp);
    }

    // 1e. Trace DCEL half-edge minimal faces independently for each connected component
    const edgeUseCount = new Map<number, number>();
    const emittedEdgeKeys = new Set<string>();

    for (const compEdges of components) {
      interface HalfEdge {
        hId: number;
        edgeIdx: number;
        from: number;
        to: number;
        verts: PolylineVertex[];
        segKinds: JoinSegKind[];
        outAng: number;
        outCurv: number;
      }
      const halfEdges: HalfEdge[] = [];
      const outgoing = new Map<number, number[]>();

      for (const eIdx of compEdges) {
        const rawOrig = getOpenVerts(eIdx);
        if (rawOrig.length < 2) continue;
        const u = edgeU.get(eIdx)!;
        const v = edgeV.get(eIdx)!;
        const snapU = clusterSnapPt[u];
        const snapV = clusterSnapPt[v];
        const raw =
          snapU || snapV
            ? rawOrig.map((pt, k) => {
                if (k === 0 && snapU) return pt.bulge ? { x: snapU.x, y: snapU.y, bulge: pt.bulge } : { x: snapU.x, y: snapU.y };
                if (k === rawOrig.length - 1 && snapV) return { x: snapV.x, y: snapV.y };
                return pt;
              })
            : rawOrig;
        const rev = reversePolylineVertices(raw);
        const rawKinds = getOpenSegKinds(eIdx);
        const revKinds = rawKinds.slice().reverse();
        const dirFwd = chainStartDir(raw);
        const dirRev = chainStartDir(rev);
        if (!dirFwd || !dirRev) continue;
        const hFwd = halfEdges.length;
        halfEdges.push({ hId: hFwd, edgeIdx: eIdx, from: u, to: v, verts: raw, segKinds: rawKinds, outAng: dirFwd.ang, outCurv: dirFwd.curv });
        const hRev = halfEdges.length;
        halfEdges.push({ hId: hRev, edgeIdx: eIdx, from: v, to: u, verts: rev, segKinds: revKinds, outAng: dirRev.ang, outCurv: dirRev.curv });
        if (!outgoing.has(u)) outgoing.set(u, []);
        if (!outgoing.has(v)) outgoing.set(v, []);
        outgoing.get(u)!.push(hFwd);
        outgoing.get(v)!.push(hRev);
      }
      if (halfEdges.length < 4) continue;

      // Sort outgoing half-edges at every vertex in exact CCW order: `(outAng ASC, outCurv ASC, geometric tie-break)`
      const posInOutgoing = new Int32Array(halfEdges.length);
      for (const list of outgoing.values()) {
        list.sort((a, b) => {
          const ha = halfEdges[a];
          const hb = halfEdges[b];
          const dAng = ha.outAng - hb.outAng;
          if (Math.abs(dAng) > 1e-6) return dAng;
          const dCurv = ha.outCurv - hb.outCurv;
          if (Math.abs(dCurv) > 1e-7) return dCurv;
          const ea = ha.verts[ha.verts.length - 1];
          const eb = hb.verts[hb.verts.length - 1];
          const la = dist(ha.verts[0], ea);
          const lb = dist(hb.verts[0], eb);
          if (Math.abs(la - lb) > 1e-6) return la - lb;
          if (Math.abs(ea.x - eb.x) > 1e-6) return ea.x - eb.x;
          if (Math.abs(ea.y - eb.y) > 1e-6) return ea.y - eb.y;
          return ha.edgeIdx - hb.edgeIdx;
        });
        for (let k = 0; k < list.length; k++) posInOutgoing[list[k]] = k;
      }

      // Next half-edge around minimal CCW face: predecessor of `twin(h)` in `h.to`'s CCW-sorted outgoing list!
      const nextHalf = new Int32Array(halfEdges.length);
      for (let h = 0; h < halfEdges.length; h++) {
        const twin = h ^ 1;
        const outList = outgoing.get(halfEdges[h].to)!;
        const tPos = posInOutgoing[twin];
        nextHalf[h] = outList[(tPos - 1 + outList.length) % outList.length];
      }

      const emitSimpleSubCycle = (subHalfs: number[]) => {
        if (subHalfs.length < 2) return;
        const seenEdges = new Set<number>();
        const cycEdges: number[] = [];
        let cycVerts: PolylineVertex[] = [];
        const cycSegKinds: JoinSegKind[] = [];
        for (let k = 0; k < subHalfs.length; k++) {
          const he = halfEdges[subHalfs[k]];
          if (seenEdges.has(he.edgeIdx)) return; // reject pinched slit reusing same undirected edge twice
          seenEdges.add(he.edgeIdx);
          cycEdges.push(he.edgeIdx);
          if (k === 0) {
            cycVerts = [...he.verts];
          } else {
            cycVerts = [...cycVerts.slice(0, -1), ...he.verts];
          }
          cycSegKinds.push(...he.segKinds);
        }
        if (dist(cycVerts[0], cycVerts[cycVerts.length - 1]) > tolMm) return;
        // Validate every corner around the closed cycle AFTER coalescing consecutive exact collinear straight
        // subdivisions (so splitting one side of an exact V-tip never triggers a false local retrace rejection!).
        const runs: Array<{ a: PolylineVertex; b: PolylineVertex; straight: boolean; ux: number; uy: number }> = [];
        for (let k = 0; k < cycVerts.length - 1; k++) {
          const a = cycVerts[k];
          const b = cycVerts[k + 1];
          const straight = Math.abs(a.bulge ?? 0) < 1e-6;
          if (straight) {
            const len = dist(a, b);
            if (len <= 1e-7) continue;
            const ux = (b.x - a.x) / len;
            const uy = (b.y - a.y) / len;
            if (runs.length > 0) {
              const prev = runs[runs.length - 1];
              if (
                prev.straight &&
                dist(prev.b, a) <= 1e-4 &&
                prev.ux * ux + prev.uy * uy > 1 - 1e-9 &&
                Math.abs(prev.ux * uy - prev.uy * ux) <= 1e-6 &&
                pointToSegDist(a, prev.a, b).d <= 1e-6
              ) {
                const nLen = dist(prev.a, b);
                if (nLen > 1e-7) {
                  prev.b = b;
                  prev.ux = (b.x - prev.a.x) / nLen;
                  prev.uy = (b.y - prev.a.y) / nLen;
                  continue;
                }
              }
            }
            runs.push({ a, b, straight: true, ux, uy });
          } else {
            runs.push({ a, b, straight: false, ux: 0, uy: 0 });
          }
        }
        if (runs.length >= 2) {
          const first = runs[0];
          const last = runs[runs.length - 1];
          if (
            first.straight &&
            last.straight &&
            dist(last.b, first.a) <= 1e-4 &&
            last.ux * first.ux + last.uy * first.uy > 1 - 1e-9 &&
            Math.abs(last.ux * first.uy - last.uy * first.ux) <= 1e-6 &&
            pointToSegDist(first.a, last.a, first.b).d <= 1e-6
          ) {
            const nLen = dist(last.a, first.b);
            if (nLen > 1e-7) {
              first.a = last.a;
              first.ux = (first.b.x - last.a.x) / nLen;
              first.uy = (first.b.y - last.a.y) / nLen;
              runs.pop();
            }
          }
        }
        for (let k = 0; k < runs.length; k++) {
          const rPrev = runs[k];
          const rNext = runs[(k + 1) % runs.length];
          if (isCollinearBacktrack(rPrev.a, rPrev.b, rNext.a, rNext.b, true)) return;
        }

        const { signedArea, pts } = loopSignedAreaAndPts(cycVerts);
        let accept = signedArea > 1e-3;
        if (!accept && Math.abs(signedArea) <= 1e-3 && pts.length >= 4 && hasSelfIntersection(pts, true)) {
          // Symmetric zero-area self-intersecting bowtie (e.g. 4 loose crossed lines): emit ONCE so
          // downstream `repairSelfIntersections` splits it cleanly into its 2 triangular CUT faces!
          const key = [...cycEdges].sort((a, b) => a - b).join(',');
          if (!emittedEdgeKeys.has(key)) {
            emittedEdgeKeys.add(key);
            accept = true;
          }
        }
        if (!accept) return;

        for (const eIdx of cycEdges) edgeUseCount.set(eIdx, (edgeUseCount.get(eIdx) ?? 0) + 1);
        const base = items[cycEdges[0]].entity;
        const newId = createId();
        const cycSources = new Set(cycEdges.map((eIdx) => origIdByEntId.get(items[eIdx].entity.id) ?? items[eIdx].entity.id));
        joinedOutSources.set(newId, cycSources);
        if (cycSources.size >= 2) joinedOutIds.add(newId);
        if (cycEdges.some((eIdx) => isNativeCurved(items[eIdx].entity))) curvedSourceIds.add(newId);
        const closeGap = dist(cycVerts[0], cycVerts[cycVerts.length - 1]);
        const lastSegBulged = Boolean(cycVerts.length >= 2 && cycVerts[cycVerts.length - 2].bulge && Math.abs(cycVerts[cycVerts.length - 2].bulge!) > 1e-6);
        const finalVerts = closeGap > 1e-4 && lastSegBulged ? cycVerts : cycVerts.slice(0, -1);
        if (finalVerts.length === cycSegKinds.length + 1) cycSegKinds.push('straight');
        joinedSegKinds.set(newId, cycSegKinds);
        out.push({
          entity: {
            id: newId,
            type: 'polyline',
            layer: base.layer,
            color: base.color,
            colorAci: base.colorAci,
            linetype: base.linetype,
            lineweight: base.lineweight,
            ltscale: base.ltscale,
            visible: true,
            vertices: finalVerts,
            closed: true,
          },
          sourceLayer,
        });
      };

      const visitedH = new Uint8Array(halfEdges.length);
      for (let h0 = 0; h0 < halfEdges.length; h0++) {
        if (visitedH[h0]) continue;
        const faceHalfs: number[] = [];
        let cur = h0;
        for (let step = 0; step <= halfEdges.length; step++) {
          if (visitedH[cur]) break;
          visitedH[cur] = 1;
          faceHalfs.push(cur);
          cur = nextHalf[cur];
          if (cur === h0) break;
        }
        if (cur !== h0 || faceHalfs.length < 2) continue;

        // Decompose vertex-pinched DCEL faces (e.g. hole touching outer box at 1 vertex) into simple sub-cycles
        const stackHalfs: number[] = [];
        const stackFromNodes: number[] = [];
        for (const h of faceHalfs) {
          const he = halfEdges[h];
          stackHalfs.push(h);
          stackFromNodes.push(he.from);
          const hitPos = stackFromNodes.indexOf(he.to);
          if (hitPos >= 0) {
            const sub = stackHalfs.splice(hitPos);
            stackFromNodes.splice(hitPos);
            emitSimpleSubCycle(sub);
          }
        }
      }
    }

    // Mark all canonical edges used by emitted faces (plus consumed duplicate wall copies for 2-sided shared edges)
    // and attribute `joinedOrigIds` via a permutation-invariant multi-cover hitting set over each consumed edge's
    // parallel-duplicate `origId` group! Any remaining unconsumed duplicate copies of a used boundary edge are
    // emitted directly to `out` (and marked `used`) so Phase 2 cannot fuse them onto touching stems or creases;
    // post-join `isSegCovered` then removes them cleanly when `removeDuplicates` is enabled!
    interface Phase1Demand {
      origs: Set<string>;
      need: number;
    }
    const p1NonDupOrigs = new Set<string>();
    const p1Demands: Phase1Demand[] = [];
    const p1TotFreq = new Map<string, number>();
    for (const [eIdx, useCnt] of edgeUseCount.entries()) {
      if (useCnt <= 0) continue;
      if (!used[eIdx]) used[eIdx] = 1;
      const dups = parallelDups.get(eIdx);
      const rawOid = origIdByEntId.get(items[eIdx].entity.id) ?? items[eIdx].entity.id;
      if (!dups || dups.length === 0) {
        p1NonDupOrigs.add(rawOid);
      } else {
        const mOrigs = new Set<string>([rawOid]);
        for (const dIdx of dups) {
          mOrigs.add(origIdByEntId.get(items[dIdx].entity.id) ?? items[dIdx].entity.id);
        }
        p1Demands.push({ origs: mOrigs, need: Math.min(useCnt, mOrigs.size) });
        for (const oid of mOrigs) p1TotFreq.set(oid, (p1TotFreq.get(oid) ?? 0) + 1);
      }
      if (dups) {
        const consume = useCnt >= 2 ? Math.min(useCnt - 1, dups.length) : 0;
        for (let k = 0; k < dups.length; k++) {
          const dIdx = dups[k];
          if (used[dIdx]) continue;
          used[dIdx] = 1;
          if (k >= consume) {
            // Snap unconsumed parallel duplicates to the same Tier-2 `clusterSnapPt` used by the canonical DCEL
            // boundary edge so post-join `isSegCovered` matches at 0.00 mm even when snap shift > 0.05 mm!
            const du = edgeU.get(dIdx)!;
            const dv = edgeV.get(dIdx)!;
            const dSnapU = clusterSnapPt[du];
            const dSnapV = clusterSnapPt[dv];
            if (dSnapU || dSnapV) {
              const dupEnt = items[dIdx].entity;
              if (dupEnt.type === 'line') {
                out.push({
                  entity: {
                    ...dupEnt,
                    p1: dSnapU ? { x: dSnapU.x, y: dSnapU.y } : dupEnt.p1,
                    p2: dSnapV ? { x: dSnapV.x, y: dSnapV.y } : dupEnt.p2,
                  },
                  sourceLayer: items[dIdx].sourceLayer,
                });
              } else if (dupEnt.type === 'polyline' && dupEnt.vertices.length >= 2) {
                const verts = dupEnt.vertices.map((pt, vi) => {
                  if (vi === 0 && dSnapU) {
                    return pt.bulge ? { x: dSnapU.x, y: dSnapU.y, bulge: pt.bulge } : { x: dSnapU.x, y: dSnapU.y };
                  }
                  if (vi === dupEnt.vertices.length - 1 && dSnapV) return { x: dSnapV.x, y: dSnapV.y };
                  return pt;
                });
                out.push({
                  entity: { ...dupEnt, vertices: verts },
                  sourceLayer: items[dIdx].sourceLayer,
                });
              } else {
                const rawOrig = getOpenVerts(dIdx);
                if (rawOrig.length >= 2) {
                  const verts = rawOrig.map((pt, vi) => {
                    if (vi === 0 && dSnapU) {
                      return pt.bulge ? { x: dSnapU.x, y: dSnapU.y, bulge: pt.bulge } : { x: dSnapU.x, y: dSnapU.y };
                    }
                    if (vi === rawOrig.length - 1 && dSnapV) return { x: dSnapV.x, y: dSnapV.y };
                    return pt;
                  });
                  const snappedEnt: PolylineEntity = {
                    id: dupEnt.id,
                    type: 'polyline',
                    layer: dupEnt.layer,
                    color: dupEnt.color,
                    ...(dupEnt.colorAci !== undefined ? { colorAci: dupEnt.colorAci } : {}),
                    linetype: dupEnt.linetype,
                    lineweight: dupEnt.lineweight,
                    ltscale: dupEnt.ltscale,
                    visible: true,
                    vertices: verts,
                    closed: false,
                  };
                  if (isNativeCurved(dupEnt)) {
                    curvedSourceIds.add(snappedEnt.id);
                    joinedSegKinds.set(snappedEnt.id, getOpenSegKinds(dIdx));
                  }
                  out.push({ entity: snappedEnt, sourceLayer: items[dIdx].sourceLayer });
                } else {
                  out.push(items[dIdx]);
                }
              }
            } else {
              out.push(items[dIdx]);
            }
          }
        }
      }
    }
    const p1Attributed = new Set<string>(p1NonDupOrigs);
    const p1RemainingNeed = (d: Phase1Demand): number => {
      let have = 0;
      for (const oid of d.origs) if (p1Attributed.has(oid)) have++;
      return Math.max(0, d.need - have);
    };
    while (true) {
      const remFreq = new Map<string, number>();
      for (const d of p1Demands) {
        if (p1RemainingNeed(d) <= 0) continue;
        for (const oid of d.origs) {
          if (!p1Attributed.has(oid)) remFreq.set(oid, (remFreq.get(oid) ?? 0) + 1);
        }
      }
      if (remFreq.size === 0) break;
      let bestOid = '';
      let bestRem = -1;
      let bestTot = -1;
      let bestKey = '';
      for (const [oid, rf] of remFreq.entries()) {
        const tf = p1TotFreq.get(oid) ?? 0;
        const gk = origGeoKey.get(oid) ?? oid;
        if (
          rf > bestRem ||
          (rf === bestRem && tf > bestTot) ||
          (rf === bestRem && tf === bestTot && (bestOid === '' || gk < bestKey))
        ) {
          bestOid = oid;
          bestRem = rf;
          bestTot = tf;
          bestKey = gk;
        }
      }
      if (!bestOid) break;
      p1Attributed.add(bestOid);
    }
    if (p1Attributed.size >= 2) {
      for (const oid of p1Attributed) joinedOrigIds.add(oid);
    }
  }

  // Map each Phase-1b parallel-duplicate group ID to the set of original source entity IDs it represents
  const dupGroupOrigIds = new Map<number, Set<string>>();
  for (let idx = 0; idx < items.length; idx++) {
    const g = dupGroupId[idx];
    if (g < 0) continue;
    const oid = origIdByEntId.get(items[idx].entity.id) ?? items[idx].entity.id;
    let s = dupGroupOrigIds.get(g);
    if (!s) {
      s = new Set();
      dupGroupOrigIds.set(g, s);
    }
    s.add(oid);
  }

  // PHASE 2: Join remaining open segments into open chains (using tight collinear/arc anti-backtracking)
  for (let i = 0; i < items.length; i++) {
    if (used[i]) continue;
    const ep = endpoints[i];
    if (!ep) {
      used[i] = 1;
      out.push(items[i]);
      continue;
    }

    used[i] = 1;
    const chainDupGroups = new Set<number>();
    if (dupGroupId[i] >= 0) chainDupGroups.add(dupGroupId[i]);
    let chainVerts: PolylineVertex[] | null = null;
    let chainSegKinds: JoinSegKind[] | null = null;
    let chainHasCurved = isNativeCurved(items[i].entity);
    let head = ep.start;
    let tail = ep.end;
    const memberIdxs: number[] = [i];
    const base = items[i].entity;
    const sourceLayer = items[i].sourceLayer;

    let progress = true;
    while (progress) {
      progress = false;
      const curVerts = chainVerts ?? getOpenVerts(i);
      const curTailPrev = curVerts.length >= 2 ? curVerts[curVerts.length - 2] : null;
      const curTail = curVerts[curVerts.length - 1];
      const curHead = curVerts[0];
      const curHeadNext = curVerts.length >= 2 ? curVerts[1] : null;

      let bestIdx = -1;
      let bestMode: 'tail-start' | 'tail-end' | 'head-end' | 'head-start' = 'tail-start';
      let bestD = tolMm + 1e-9;

      const consider = (
        j: number,
        mode: 'tail-start' | 'tail-end' | 'head-end' | 'head-start',
        d: number,
      ) => {
        if (d >= bestD) return;
        if (dupGroupId[j] >= 0 && chainDupGroups.has(dupGroupId[j])) return;
        const rawNext = getOpenVerts(j);
        if (rawNext.length < 2) return;
        const oriented =
          mode === 'tail-end' || mode === 'head-start' ? reversePolylineVertices(rawNext) : rawNext;
        const attachAtTail = mode === 'tail-start' || mode === 'tail-end';
        if (attachAtTail && curTailPrev && isCollinearBacktrack(curTailPrev, curTail, oriented[0], oriented[1])) {
          return;
        }
        if (
          !attachAtTail &&
          curHeadNext &&
          isCollinearBacktrack(oriented[oriented.length - 2], oriented[oriented.length - 1], curHead, curHeadNext)
        ) {
          return;
        }
        bestD = d;
        bestIdx = j;
        bestMode = mode;
      };

      for (let j = 0; j < items.length; j++) {
        if (used[j] || items[j].sourceLayer !== sourceLayer) continue;
        const epj = endpoints[j];
        if (!epj) continue;
        consider(j, 'tail-start', dist(tail, epj.start));
        consider(j, 'tail-end', dist(tail, epj.end));
        consider(j, 'head-end', dist(head, epj.end));
        consider(j, 'head-start', dist(head, epj.start));
      }

      if (bestIdx >= 0) {
        used[bestIdx] = 1;
        if (dupGroupId[bestIdx] >= 0) chainDupGroups.add(dupGroupId[bestIdx]);
        if (isNativeCurved(items[bestIdx].entity)) chainHasCurved = true;
        memberIdxs.push(bestIdx);
        progress = true;
        if (!chainVerts) {
          chainVerts = getOpenVerts(i);
          chainSegKinds = getOpenSegKinds(i);
        }
        const nextVerts = getOpenVerts(bestIdx);
        const nextKinds = getOpenSegKinds(bestIdx);
        if (bestMode === 'tail-start') {
          chainVerts = [...chainVerts.slice(0, -1), ...nextVerts];
          chainSegKinds = [...chainSegKinds!, ...nextKinds];
        } else if (bestMode === 'tail-end') {
          chainVerts = [...chainVerts.slice(0, -1), ...reversePolylineVertices(nextVerts)];
          chainSegKinds = [...chainSegKinds!, ...nextKinds.slice().reverse()];
        } else if (bestMode === 'head-end') {
          chainVerts = [...nextVerts.slice(0, -1), ...chainVerts];
          chainSegKinds = [...nextKinds, ...chainSegKinds!];
        } else {
          chainVerts = [...reversePolylineVertices(nextVerts).slice(0, -1), ...chainVerts];
          chainSegKinds = [...nextKinds.slice().reverse(), ...chainSegKinds!];
        }
        head = chainVerts[0];
        tail = chainVerts[chainVerts.length - 1];
        const loopGap = dist(head, tail);
        if (loopGap <= tolMm) {
          // Only defer fuzzy closure (loopGap > 1e-4) if an unused non-backtracking continuation from `tail`
          // (or `head`) actually reaches the OPPOSITE chain endpoint via unused same-layer edges — never for
          // dead-end external stems!
          let hasCloserExactCont = false;
          if (loopGap > 1e-4) {
            const exactCut = Math.min(loopGap * 0.5, 1e-3);
            const cands: number[] = [];
            for (let j = 0; j < items.length; j++) {
              if (used[j] || items[j].sourceLayer !== sourceLayer) continue;
              if (dupGroupId[j] >= 0 && chainDupGroups.has(dupGroupId[j])) continue;
              if (!endpoints[j]) continue;
              cands.push(j);
            }
            const canReachOpposite = (startPt: Point2D, goalPt: Point2D, attachAtTail: boolean): boolean => {
              const visHalf = new Uint8Array(items.length * 2);
              const q: Array<{ pt: Point2D; prevA: PolylineVertex; prevB: PolylineVertex; edgeIdx: number }> = [];
              const refPrev = attachAtTail ? chainVerts![chainVerts!.length - 2] : null;
              const refEnd = attachAtTail ? chainVerts![chainVerts!.length - 1] : chainVerts![0];
              const refNext = !attachAtTail ? chainVerts![1] : null;
              const trySeedDir = (j: number, rawNext: PolylineVertex[], useStart: boolean): boolean => {
                const h = j * 2 + (useStart ? 0 : 1);
                if (visHalf[h]) return false;
                const walkVerts = useStart ? rawNext : reversePolylineVertices(rawNext);
                const oriented = attachAtTail ? walkVerts : reversePolylineVertices(walkVerts);
                if (attachAtTail && refPrev && isCollinearBacktrack(refPrev, refEnd, oriented[0], oriented[1])) {
                  return false;
                }
                if (
                  !attachAtTail &&
                  refNext &&
                  isCollinearBacktrack(oriented[oriented.length - 2], oriented[oriented.length - 1], refEnd, refNext)
                ) {
                  return false;
                }
                const farPt = walkVerts[walkVerts.length - 1];
                if (dist(farPt, goalPt) <= tolMm && dist(farPt, goalPt) < dist(farPt, startPt)) return true;
                visHalf[h] = 1;
                q.push({
                  pt: farPt,
                  prevA: walkVerts[walkVerts.length - 2],
                  prevB: farPt,
                  edgeIdx: j,
                });
                return false;
              };
              for (const j of cands) {
                const epj = endpoints[j]!;
                const dS = dist(startPt, epj.start);
                const dE = dist(startPt, epj.end);
                if (dS > exactCut && dE > exactCut) continue;
                const rawNext = getOpenVerts(j);
                if (rawNext.length < 2) continue;
                if (dS <= exactCut && trySeedDir(j, rawNext, true)) return true;
                if (dE <= exactCut && trySeedDir(j, rawNext, false)) return true;
              }
              while (q.length > 0) {
                const cur = q.shift()!;
                for (const j of cands) {
                  if (j === cur.edgeIdx) continue;
                  const epj = endpoints[j]!;
                  const dS = dist(cur.pt, epj.start);
                  const dE = dist(cur.pt, epj.end);
                  if (dS > tolMm && dE > tolMm) continue;
                  const rawNext = getOpenVerts(j);
                  if (rawNext.length < 2) continue;
                  const tryStepDir = (useStart: boolean): boolean => {
                    const h = j * 2 + (useStart ? 0 : 1);
                    if (visHalf[h]) return false;
                    const walkVerts = useStart ? rawNext : reversePolylineVertices(rawNext);
                    if (isCollinearBacktrack(cur.prevA, cur.prevB, walkVerts[0], walkVerts[1])) return false;
                    const farPt = walkVerts[walkVerts.length - 1];
                    if (dist(farPt, goalPt) <= tolMm && dist(farPt, goalPt) < dist(farPt, startPt)) return true;
                    visHalf[h] = 1;
                    q.push({
                      pt: farPt,
                      prevA: walkVerts[walkVerts.length - 2],
                      prevB: farPt,
                      edgeIdx: j,
                    });
                    return false;
                  };
                  if (dS <= tolMm && tryStepDir(true)) return true;
                  if (dE <= tolMm && tryStepDir(false)) return true;
                }
              }
              return false;
            };
            if (cands.length > 0) {
              hasCloserExactCont = canReachOpposite(tail, head, true) || canReachOpposite(head, tail, false);
            }
          }
          if (!hasCloserExactCont) {
            const check = loopSignedAreaAndPts(chainVerts);
            if (Math.abs(check.signedArea) > 1e-3 || (check.pts.length >= 4 && hasSelfIntersection(check.pts, true))) {
              break;
            }
          }
        }
      }
    }

    let chainJoinsOriginals = false;
    if (memberIdxs.length > 1 && chainVerts) {
      // Only attribute Phase-2 chaining to `joinedOrigIds` when no single original entity already covers every
      // fragment of the chain (directly or via an exact parallel duplicate created by `splitCollinearOverlaps`).
      let commonOrigIds: Set<string> | null = null;
      const nonDupOrigIds = new Set<string>();
      for (const mIdx of memberIdxs) {
        const g = dupGroupId[mIdx];
        const rawOid = origIdByEntId.get(items[mIdx].entity.id) ?? items[mIdx].entity.id;
        const mOrigs = g >= 0 && dupGroupOrigIds.has(g) ? dupGroupOrigIds.get(g)! : new Set([rawOid]);
        if (g < 0) nonDupOrigIds.add(rawOid);
        if (commonOrigIds === null) {
          commonOrigIds = new Set(mOrigs);
        } else {
          for (const oid of Array.from(commonOrigIds)) {
            if (!mOrigs.has(oid)) commonOrigIds.delete(oid);
          }
        }
      }
      if (!commonOrigIds || commonOrigIds.size === 0) {
        const attributed = new Set<string>(nonDupOrigIds);
        // Permutation-invariant minimal hitting-set selection over remaining uncovered fragment `mOrigs` sets
        // (breaks ties by remaining frequency DESC, total chain frequency DESC, then deterministic `origGeoKey` ASC).
        const allFragSets: Array<Set<string>> = [];
        const totalFreq = new Map<string, number>();
        for (const mIdx of memberIdxs) {
          const g = dupGroupId[mIdx];
          if (g < 0) continue;
          const mOrigs = dupGroupOrigIds.get(g);
          if (!mOrigs || mOrigs.size === 0) continue;
          allFragSets.push(mOrigs);
          for (const oid of mOrigs) totalFreq.set(oid, (totalFreq.get(oid) ?? 0) + 1);
        }
        let uncovered = allFragSets.filter((s) => {
          for (const oid of s) if (attributed.has(oid)) return false;
          return true;
        });
        while (uncovered.length > 0) {
          const remFreq = new Map<string, number>();
          for (const s of uncovered) {
            for (const oid of s) remFreq.set(oid, (remFreq.get(oid) ?? 0) + 1);
          }
          let bestOid = '';
          let bestRem = -1;
          let bestTot = -1;
          let bestKey = '';
          for (const [oid, rf] of remFreq.entries()) {
            const tf = totalFreq.get(oid) ?? 0;
            const gk = origGeoKey.get(oid) ?? oid;
            if (
              rf > bestRem ||
              (rf === bestRem && tf > bestTot) ||
              (rf === bestRem && tf === bestTot && (bestOid === '' || gk < bestKey))
            ) {
              bestOid = oid;
              bestRem = rf;
              bestTot = tf;
              bestKey = gk;
            }
          }
          if (!bestOid) break;
          attributed.add(bestOid);
          uncovered = uncovered.filter((s) => !s.has(bestOid));
        }
        if (attributed.size >= 2) {
          for (const oid of attributed) joinedOrigIds.add(oid);
          chainJoinsOriginals = true;
        }
      }
      let closed = false;
      const finalGap = dist(chainVerts[0], chainVerts[chainVerts.length - 1]);
      if (finalGap <= tolMm) {
        const check = loopSignedAreaAndPts(chainVerts);
        closed = Math.abs(check.signedArea) > 1e-3 || (check.pts.length >= 4 && hasSelfIntersection(check.pts, true));
      }
      if (closed) {
        const lastSegBulged = Boolean(
          chainVerts.length >= 2 &&
            chainVerts[chainVerts.length - 2].bulge &&
            Math.abs(chainVerts[chainVerts.length - 2].bulge!) > 1e-6,
        );
        if (finalGap <= 1e-4 || !lastSegBulged) {
          chainVerts = chainVerts.slice(0, -1);
        } else if (chainSegKinds) {
          chainSegKinds = [...chainSegKinds, 'straight'];
        }
      }
      const newId = createId();
      joinedOutSources.set(newId, new Set(memberIdxs.map((mIdx) => origIdByEntId.get(items[mIdx].entity.id) ?? items[mIdx].entity.id)));
      if (chainJoinsOriginals) joinedOutIds.add(newId);
      if (chainHasCurved) curvedSourceIds.add(newId);
      if (chainSegKinds) joinedSegKinds.set(newId, chainSegKinds);
      out.push({
        entity: {
          id: newId,
          type: 'polyline',
          layer: base.layer,
          color: base.color,
          colorAci: base.colorAci,
          linetype: base.linetype,
          lineweight: base.lineweight,
          ltscale: base.ltscale,
          visible: true,
          vertices: chainVerts,
          closed,
        },
        sourceLayer,
      });
    } else {
      out.push(items[i]);
    }
  }

  return { joined: out, joinedCount: joinedOrigIds.size, curvedSourceIds, joinedSegKinds, joinedOutIds, joinedOutSources, pieceSource: origIdByEntId };
}

/** Expand an open stroke into a closed laser-cut slot of width `slotWidthMm` with rounded caps. */
function expandOpenStrokeToSlot(e: CadEntity, slotWidthMm: number, tolMm: number): PolylineEntity | null {
  const { pts } = sampleEntityPoints(e, tolMm);
  if (pts.length < 2) return null;
  const r = Math.max(0.15, slotWidthMm * 0.5);
  const left: Point2D[] = [];
  const right: Point2D[] = [];

  for (let i = 0; i < pts.length; i++) {
    let tx = 0, ty = 0;
    if (i > 0) {
      const dx = pts[i].x - pts[i - 1].x;
      const dy = pts[i].y - pts[i - 1].y;
      const l = Math.hypot(dx, dy);
      if (l > 1e-9) { tx += dx / l; ty += dy / l; }
    }
    if (i < pts.length - 1) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      const l = Math.hypot(dx, dy);
      if (l > 1e-9) { tx += dx / l; ty += dy / l; }
    }
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-9) continue;
    const nx = -ty / tl;
    const ny = tx / tl;
    left.push({ x: pts[i].x + nx * r, y: pts[i].y + ny * r });
    right.push({ x: pts[i].x - nx * r, y: pts[i].y - ny * r });
  }
  if (left.length < 2) return null;

  // Build closed outline with semicircular end caps via bulges!
  const vertices: PolylineVertex[] = [];
  for (let i = 0; i < left.length - 1; i++) vertices.push({ x: left[i].x, y: left[i].y });
  // End cap from left[last] -> right[last] (clockwise semicircle = bulge -1)
  vertices.push({ x: left[left.length - 1].x, y: left[left.length - 1].y, bulge: -1 });
  for (let i = right.length - 1; i > 0; i--) vertices.push({ x: right[i].x, y: right[i].y });
  // Start cap from right[0] -> left[0] (clockwise semicircle = bulge -1)
  vertices.push({ x: right[0].x, y: right[0].y, bulge: -1 });

  return {
    id: createId(),
    type: 'polyline',
    layer: e.layer,
    color: e.color,
    colorAci: e.colorAci,
    linetype: 'CONTINUOUS',
    lineweight: e.lineweight,
    ltscale: 1,
    visible: true,
    vertices,
    closed: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Stencil Bridge (Tab) Builder for Floating Inner Islands
// ---------------------------------------------------------------------------------------------

interface LoopRecord {
  id: string;
  entity: CadEntity;
  sourceLayer: string;
  pts: Point2D[];
  bbox: BBox;
  area: number;
  depth: number;
  parentIdx: number;
}

function buildLoopHierarchy(
  items: Array<{ entity: CadEntity; sourceLayer: string }>,
  tolMm: number,
  /** Laser-Heal only: a coincident copy of a container already counted is one wall, not two. */
  oneWallPerCopy = false,
): LoopRecord[] {
  const recs: LoopRecord[] = [];
  for (const it of items) {
    const sampled = sampleEntityPoints(it.entity, tolMm);
    if (!sampled.closed || sampled.pts.length < 3) continue;
    const bb = bboxOfPts(sampled.pts);
    if (!bb) continue;
    const area = Math.abs(polygonSignedArea(sampled.pts));
    if (area < 1e-6) continue;
    recs.push({
      id: it.entity.id,
      entity: it.entity,
      sourceLayer: it.sourceLayer,
      pts: sampled.pts,
      bbox: bb,
      area,
      depth: 0,
      parentIdx: -1,
    });
  }

  const minDistToLoopEdges = (pt: Point2D, loop: readonly Point2D[]): number => {
    let best = Infinity;
    const n = loop.length;
    for (let k = 0; k < n; k++) {
      const d = pointToSegDist(pt, loop[k], loop[(k + 1) % n]).d;
      if (d < best) best = d;
    }
    return best;
  };

  // Compute a guaranteed strictly interior witness point of a closed polygon (invariant to vertex cycling
  // and safe for concave/C-shaped/ring polygons where centroid may fall outside!).
  const polygonInteriorWitness = (pts: readonly Point2D[], bb: BBox): Point2D => {
    const n = pts.length;
    if (n < 3) return pts[0];
    // Fast path: Green's-theorem area-weighted centroid
    let a2 = 0;
    let cx = 0;
    let cy = 0;
    for (let k = 0; k < n; k++) {
      const p0 = pts[k];
      const p1 = pts[(k + 1) % n];
      const cross = p0.x * p1.y - p1.x * p0.y;
      a2 += cross;
      cx += (p0.x + p1.x) * cross;
      cy += (p0.y + p1.y) * cross;
    }
    if (Math.abs(a2) > 1e-12) {
      const cent: Point2D = { x: cx / (3 * a2), y: cy / (3 * a2) };
      if (pointInPolygon(cent, pts) && minDistToLoopEdges(cent, pts) > 1e-4) {
        return cent;
      }
    }
    // Fallback for concave/C-shaped/crescent polygons: horizontal scanline odd-even interior midpoint with max clearance
    let bestPt: Point2D | null = null;
    let bestClear = -1;
    const h = bb.maxY - bb.minY;
    if (h > 1e-9) {
      for (const frac of [0.5, 0.37, 0.63, 0.23, 0.77]) {
        const y = bb.minY + h * frac;
        const xs: number[] = [];
        for (let k = 0; k < n; k++) {
          const p0 = pts[k];
          const p1 = pts[(k + 1) % n];
          if ((p0.y <= y && p1.y > y) || (p1.y <= y && p0.y > y)) {
            xs.push(p0.x + ((y - p0.y) * (p1.x - p0.x)) / (p1.y - p0.y));
          }
        }
        xs.sort((a, b) => a - b);
        for (let m = 0; m + 1 < xs.length; m += 2) {
          const mid: Point2D = { x: (xs[m] + xs[m + 1]) * 0.5, y };
          if (pointInPolygon(mid, pts)) {
            const clr = minDistToLoopEdges(mid, pts);
            if (clr > bestClear) {
              bestClear = clr;
              bestPt = mid;
            }
          }
        }
      }
    }
    return bestPt ?? pts[0];
  };

  const witnesses = recs.map((r) => polygonInteriorWitness(r.pts, r.bbox));
  const extremes = recs.map((r) => {
    let minXPt = r.pts[0];
    let maxXPt = r.pts[0];
    let minYPt = r.pts[0];
    let maxYPt = r.pts[0];
    for (const p of r.pts) {
      if (p.x < minXPt.x) minXPt = p;
      if (p.x > maxXPt.x) maxXPt = p;
      if (p.y < minYPt.y) minYPt = p;
      if (p.y > maxYPt.y) maxYPt = p;
    }
    return [minXPt, maxXPt, minYPt, maxYPt];
  });

  const counted: number[] = [];
  for (let i = 0; i < recs.length; i++) {
    const bbI = recs[i].bbox;
    const witnessI = witnesses[i];
    const extI = extremes[i];
    let depth = 0;
    let parentIdx = -1;
    let parentArea = Infinity;
    counted.length = 0;
    for (let j = 0; j < recs.length; j++) {
      if (i === j) continue;
      if (recs[j].area <= recs[i].area * 1.001) continue;
      const bbJ = recs[j].bbox;
      // Whole-loop bounding-box containment guard (instantly rejects adjacent cells sharing vertices/edges!)
      if (
        bbI.minX < bbJ.minX - 1e-3 ||
        bbI.maxX > bbJ.maxX + 1e-3 ||
        bbI.minY < bbJ.minY - 1e-3 ||
        bbI.maxY > bbJ.maxY + 1e-3
      ) {
        continue;
      }
      // Strictly interior witness containment (never fooled by boundary-point ray casting!)
      if (!pointInPolygon(witnessI, recs[j].pts) || minDistToLoopEdges(witnessI, recs[j].pts) <= 1e-5) {
        continue;
      }
      // Verify no extreme vertex of `i` lies strictly outside `j` (handles shared-edge non-nested loops)
      let allInsideOrOn = true;
      for (const ep of extI) {
        if (!pointInPolygon(ep, recs[j].pts) && minDistToLoopEdges(ep, recs[j].pts) > 1e-3) {
          allInsideOrOn = false;
          break;
        }
      }
      if (!allInsideOrOn) continue;
      // A coincident copy of a container already counted (a doubled outline) is one wall, not two: counting
      // it would turn a plain hole into a "floating island" (UX test R2: Islands 2→0 on a doubled keychain).
      let dupOfCounted = false;
      for (let c = 0; oneWallPerCopy && c < counted.length; c++) {
        const k = counted[c];
        const bbK = recs[k].bbox;
        if (
          Math.abs(bbK.minX - bbJ.minX) <= 1e-3 &&
          Math.abs(bbK.maxX - bbJ.maxX) <= 1e-3 &&
          Math.abs(bbK.minY - bbJ.minY) <= 1e-3 &&
          Math.abs(bbK.maxY - bbJ.maxY) <= 1e-3 &&
          Math.abs(recs[k].area - recs[j].area) <= recs[j].area * 0.001
        ) {
          dupOfCounted = true;
          break;
        }
      }
      if (dupOfCounted) continue;
      counted.push(j);
      depth++;
      if (recs[j].area < parentArea) {
        parentArea = recs[j].area;
        parentIdx = j;
      }
    }
    recs[i].depth = depth;
    recs[i].parentIdx = parentIdx;
  }
  return recs;
}

/** Ray-polygon first hit distance along unit direction `dir` (for exact local material thickness clamping). */
function rayFirstHitDist(
  origin: Point2D,
  dir: Point2D,
  loops: readonly (readonly Point2D[])[],
  minT = 1e-3,
): number {
  let bestT = Infinity;
  for (const loop of loops) {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
      const c = loop[i];
      const d = loop[(i + 1) % n];
      const ex = d.x - c.x;
      const ey = d.y - c.y;
      const denom = dir.x * ey - dir.y * ex;
      if (Math.abs(denom) < 1e-11) continue;
      const t = ((c.x - origin.x) * ey - (c.y - origin.y) * ex) / denom;
      const u = ((c.x - origin.x) * dir.y - (c.y - origin.y) * dir.x) / denom;
      if (t > minT && u >= -1e-6 && u <= 1 + 1e-6 && t < bestT) {
        bestT = t;
      }
    }
  }
  return bestT;
}

/** A separate check on the finished paths. Never clip or move an engraving.
 * A stroke can run all the way through a window with both endpoints on the plate.
 * If no edge touches, one point suffices to classify the whole connected stroke. */
function checkEngraving(
  marks: readonly CadEntity[], loops: readonly LoopRecord[], tolerance: number,
): Point2D | 'clear' | 'unchecked' {
  // Allow for chord error on both paths, including the step caps in sampleEntityPoints.
  function uncertainty(e: CadEntity): number {
    if (e.type === 'line') return 0;
    if (e.type === 'circle' || e.type === 'arc') return Math.max(tolerance, e.radius * (1 - Math.cos(Math.PI / 2048)));
    if (e.type !== 'polyline') return tolerance;
    let pad = 0;
    for (let i = 0; i < e.vertices.length; i++) {
      const a = e.vertices[i], b = e.vertices[(i + 1) % e.vertices.length];
      const bulge = Math.abs(a.bulge ?? 0);
      if (!bulge) continue;
      const chord = dist(a, b);
      const radius = chord * (1 + bulge * bulge) / (4 * bulge);
      const halfStep = Math.max(0.001, 2 * Math.atan(bulge) / 1024);
      pad = Math.max(pad, bulge <= 1e-6 ? chord * bulge / 2 : Math.max(tolerance, radius * (1 - Math.cos(halfStep))));
    }
    return pad;
  }

  const margins = loops.map(l => uncertainty(l.entity));
  let budget = 2_000_000;
  let uncertain = false;
  for (const mark of marks) {
    const { pts, closed, truncated } = sampleEntityPoints(mark, tolerance);
    const box = bboxOfPts(pts);
    if (!box || pts.length < 2 || truncated || pts.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return 'unchecked';
    const pad = uncertainty(mark);
    let depth = -1;
    for (let k = 0; k < loops.length; k++) {
      if (--budget < 0) return 'unchecked';
      const loop = loops[k];
      const margin = pad + margins[k] + 1e-6;
      if (!bboxesOverlap(box, loop.bbox, margin)) continue;
      const edge = loop.pts;
      if (pointInPolygon(pts[0], edge)) depth = Math.max(depth, loop.depth);
      for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        for (let j = 0; j < edge.length; j++) {
          if (--budget < 0) return 'unchecked';
          const c = edge[j], d = edge[(j + 1) % edge.length];
          if (Math.max(a.x,b.x) + margin < Math.min(c.x,d.x) || Math.max(c.x,d.x) + margin < Math.min(a.x,b.x) ||
              Math.max(a.y,b.y) + margin < Math.min(c.y,d.y) || Math.max(c.y,d.y) + margin < Math.min(a.y,b.y)) continue;
          const hit = segIntersectPoint(a, b, c, d, true);
          if (hit) return hit;
          const ac = pointToSegDist(a, c, d).d, bc = pointToSegDist(b, c, d).d;
          const ca = pointToSegDist(c, a, b).d, da = pointToSegDist(d, a, b).d;
          if (ac <= 1e-6) return a;
          if (bc <= 1e-6) return b;
          if (ca <= 1e-6) return c;
          if (da <= 1e-6) return d;
          if (Math.min(ac, bc, ca, da) <= margin) uncertain = true;
        }
      }
    }
    if (depth % 2 === 1) return pts[0];
    if (depth < 0) uncertain = true;
  }
  return uncertain ? 'unchecked' : 'clear';
}

/** Check whether an open segment `(p0, p1)` strictly crosses any edge of `poly`. */
function segCrossesPolygonEdges(p0: Point2D, p1: Point2D, poly: readonly Point2D[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    if (segIntersectPoint(p0, p1, poly[i], poly[(i + 1) % n])) return true;
  }
  return false;
}

/** Even-odd point-in-region test across a list of closed cutout loops. */
function isPointInsideLoopsEvenOdd(p: Point2D, loops: readonly (readonly Point2D[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    if (loop.length >= 3 && pointInPolygon(p, loop)) inside = !inside;
  }
  return inside;
}

/**
 * Exact continuous minimum clearance along `+u` from the full bridge-end segment `[b - hw*nHat, b + hw*nHat]`
 * to all edges of `outerObstacleLoops` (excluding entry walls of `holePts` itself).
 * Eliminates all blind gaps between discrete rays: even a narrow opposing septum finger anywhere across
 * the bridge width clamps `extHole` accurately.
 */
function bridgeEndWallClearance(
  b: Point2D,
  ux: number,
  uy: number,
  halfWidth: number,
  refLoop: readonly Point2D[],
  obstacleLoops: readonly (readonly Point2D[])[],
  refSolidInside = false,
): number {
  const nHatX = -uy;
  const nHatY = ux;
  const hw = halfWidth + 1e-4;
  let bestS = Infinity;
  const isSolidRef = (pt: Point2D): boolean => (refSolidInside ? pointInPolygon(pt, refLoop) : !pointInPolygon(pt, refLoop));
  const isVoidRef = (pt: Point2D): boolean => !isSolidRef(pt);

  const checkCandidate = (sHit: number, vHit: number, isRefLoop: boolean): boolean => {
    if (sHit <= 1e-3 || sHit >= bestS) return false;
    if (isRefLoop) {
      // A hit on `refLoop` itself is a TRUE opposing cavity/flange wall iff moving across `sHit` along `u`
      // transitions strictly from SOLID into VOID (`!pointInPolygon -> pointInPolygon` for `holePts`,
      // or `pointInPolygon -> !pointInPolygon` for `islandPts`).
      const step = Math.min(1e-3, sHit * 0.4);
      const before = {
        x: b.x + ux * (sHit - step) + nHatX * vHit,
        y: b.y + uy * (sHit - step) + nHatY * vHit,
      };
      const after = {
        x: b.x + ux * (sHit + step) + nHatX * vHit,
        y: b.y + uy * (sHit + step) + nHatY * vHit,
      };
      if (!isSolidRef(before) || !isVoidRef(after)) return false;
    }
    bestS = sHit;
    return true;
  };

  for (const loop of obstacleLoops) {
    const n = loop.length;
    if (n < 2) continue;
    const isRefLoop = loop === refLoop;
    for (let i = 0; i < n; i++) {
      const p = loop[i];
      const q = loop[(i + 1) % n];
      const px = p.x - b.x;
      const py = p.y - b.y;
      const qx = q.x - b.x;
      const qy = q.y - b.y;
      const s1 = px * ux + py * uy;
      const v1 = px * nHatX + py * nHatY;
      const s2 = qx * ux + qy * uy;
      const v2 = qx * nHatX + qy * nHatY;

      if (s1 <= 1e-3 && s2 <= 1e-3) continue;
      if (s1 >= bestS && s2 >= bestS) continue;
      if ((v1 < -hw && v2 < -hw) || (v1 > hw && v2 > hw)) continue;

      let tMin = 0;
      let tMax = 1;
      const dv = v2 - v1;
      // Skip longitudinal edges of `refLoop` parallel to `u` (true opposing walls/flanges/fingers have non-longitudinal edges)
      if (isRefLoop && Math.abs(dv) < 1e-6) continue;
      if (Math.abs(dv) < 1e-12) {
        if (v1 < -hw || v1 > hw) continue;
      } else {
        let ta = (-hw - v1) / dv;
        let tb = (hw - v1) / dv;
        if (ta > tb) {
          const tmp = ta;
          ta = tb;
          tb = tmp;
        }
        tMin = Math.max(tMin, ta);
        tMax = Math.min(tMax, tb);
        if (tMin > tMax + 1e-12) continue;
        if (tMin > tMax) tMin = tMax = (tMin + tMax) * 0.5;
      }

      const ds = s2 - s1;
      let sA = s1 + ds * tMin;
      let sB = s1 + ds * tMax;
      if (sA <= 1e-3 && sB <= 1e-3) continue;
      const crossedZero = Math.min(sA, sB) <= 1e-3;
      if (Math.abs(ds) > 1e-12) {
        const tZero = (1.5e-3 - s1) / ds;
        if (sA <= 1e-3 && sB > 1.5e-3 && tZero >= tMin && tZero <= tMax) {
          tMin = tZero;
          sA = s1 + ds * tMin;
        } else if (sB <= 1e-3 && sA > 1.5e-3 && tZero >= tMin && tZero <= tMax) {
          tMax = tZero;
          sB = s1 + ds * tMax;
        }
      }
      if (isRefLoop && crossedZero) {
        // Exact entry-side solid-vs-void check (no slope heuristic!): if open void sits immediately
        // in front of `s = 0` at `vEntry`, this edge is an entry lug/step/taper flank (skip);
        // if solid sits in front of `s = 0`, this is an opposing cavity wall!
        const vEntry = sA < sB ? v1 + dv * tMin : v1 + dv * tMax;
        const pFront = {
          x: b.x - ux * 1e-3 + nHatX * vEntry,
          y: b.y - uy * 1e-3 + nHatY * vEntry,
        };
        if (isVoidRef(pFront)) continue;
      }

      const vA = v1 + dv * tMin;
      const vB = v1 + dv * tMax;
      if (Math.abs(sA - sB) < 1e-5) {
        checkCandidate((sA + sB) * 0.5, (vA + vB) * 0.5, isRefLoop);
      } else {
        const leadIsA = sA < sB;
        const sLead = leadIsA ? sA : sB;
        const vLead = leadIsA ? vA : vB;
        if (!checkCandidate(sLead, vLead, isRefLoop)) {
          // For sharp opposing V-cavity tips (e.g. a 500 mm edge grazed at its tip), probe small FIXED
          // physical offsets (2 um, 10 um, 50 um) along the clipped edge (converting mm -> original edge
          // parameter via `offMm * dtSpan / clippedLen === offMm / origLen`), only when `beforeLead` is solid.
          const stepLead = Math.min(1e-3, sLead * 0.4);
          const beforeLead = {
            x: b.x + ux * (sLead - stepLead) + nHatX * vLead,
            y: b.y + uy * (sLead - stepLead) + nHatY * vLead,
          };
          if (!isRefLoop || isSolidRef(beforeLead)) {
            const dtSpan = tMax - tMin;
            const clippedLen = Math.hypot(ds * dtSpan, dv * dtSpan);
            if (clippedLen > 1e-6 && dtSpan > 1e-12) {
              for (const offMm of [2e-3, 1e-2, 5e-2]) {
                const dt = Math.min(dtSpan * 0.5, (offMm * dtSpan) / clippedLen);
                const tProbe = leadIsA ? tMin + dt : tMax - dt;
                if (checkCandidate(s1 + ds * tProbe, v1 + dv * tProbe, isRefLoop)) break;
              }
            }
          }
        }
      }
    }
  }

  return bestS;
}

/**
 * Build a stencil retention bridge rectangle spanning island anchor `a` -> enclosing hole point `b`.
 * Uses adaptive transverse seating inside `islandPts` clamped by exact continuous full-width
 * island clearance along `-u` (preventing thin-flange/serif punch-throughs and cavity sealing),
 * and clamps `extHole` using exact continuous full-width clearance against `outerObstacleLoops`
 * (including `holePts` itself for non-convex C/U-shaped holes).
 */
function buildBridgeRect(
  a: Point2D,
  b: Point2D,
  widthMm: number,
  islandPts: readonly Point2D[],
  holePts: readonly Point2D[],
  outerObstacleLoops: readonly Point2D[][] = [],
  islandObstacleLoops: readonly (readonly Point2D[])[] = [islandPts],
  /** The far end seats in another island (solid inside `holePts`) instead of in the hole wall (solid outside). */
  farSolidInside = false,
): { rect: Point2D[]; extIsland: number; extHole: number; islandDepth: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { rect: [], extIsland: 0, extHole: 0, islandDepth: 0 };
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy * (widthMm * 0.5);
  const ny = ux * (widthMm * 0.5);

  // Measure BOTH centerline depth AND exact continuous full-width clearance along `-u` across `[a - hw, a + hw]`
  // (against both `islandPts` itself and any depth-3 inner holes!) so thin flanges/serifs and thin-walled
  // ring islands are NEVER punched through into open cavities or inner holes!
  const islandDepth = rayFirstHitDist(a, { x: -ux, y: -uy }, islandObstacleLoops);
  const islandWallClear = bridgeEndWallClearance(a, -ux, -uy, widthMm * 0.5, islandPts, islandObstacleLoops, true);
  const effIslandDepth = Math.min(islandDepth, islandWallClear);
  const baseIslandExt = Math.max(0.25, widthMm * 0.55);
  const safeFallbackExt = Number.isFinite(effIslandDepth)
    ? Math.min(baseIslandExt, Math.max(1e-4, effIslandDepth * 0.42))
    : Math.min(baseIslandExt, Math.max(0.15, len * 0.25));
  const maxSafeIslandExt = Number.isFinite(effIslandDepth)
    ? Math.min(
        Number.isFinite(islandDepth) ? islandDepth * 0.45 : Infinity,
        Number.isFinite(islandWallClear) ? islandWallClear * 0.85 : Infinity,
        Math.max(baseIslandExt, widthMm * 6),
      )
    : safeFallbackExt;

  const backEdgeSeated = (d: number): boolean => {
    const c = { x: a.x - ux * d, y: a.y - uy * d };
    const left = { x: c.x + nx, y: c.y + ny };
    const right = { x: c.x - nx, y: c.y - ny };
    return (
      pointInPolygon(c, islandPts) &&
      pointInPolygon(left, islandPts) &&
      pointInPolygon(right, islandPts) &&
      !segCrossesPolygonEdges(left, right, islandPts)
    );
  };

  let extIsland = safeFallbackExt;
  if (maxSafeIslandExt > safeFallbackExt + 1e-4 && !backEdgeSeated(extIsland)) {
    const steps = 24;
    for (let k = 1; k <= steps; k++) {
      const d = safeFallbackExt + ((maxSafeIslandExt - safeFallbackExt) * k) / steps;
      if (backEdgeSeated(d)) {
        const padded = Math.min(maxSafeIslandExt, d + Math.min(0.15, widthMm * 0.1));
        extIsland = backEdgeSeated(padded) ? padded : d;
        break;
      }
    }
  }

  // Exact continuous full-width wall clearance across `[b - n, b + n]` along `+u` so bridges
  // never punch into thin opposing walls or narrow septum fingers anywhere across the bridge width.
  const wallDepth =
    outerObstacleLoops.length > 0
      ? bridgeEndWallClearance(b, ux, uy, widthMm * 0.5, holePts, outerObstacleLoops, farSolidInside)
      : Infinity;
  const desiredHoleExt = Math.max(0.25, widthMm * 0.35);
  const extHole = Number.isFinite(wallDepth)
    ? Math.min(desiredHoleExt, Math.max(1e-4, wallDepth * 0.42))
    : desiredHoleExt;

  const p0 = { x: a.x - ux * extIsland, y: a.y - uy * extIsland };
  const p1 = { x: b.x + ux * extHole, y: b.y + uy * extHole };
  return {
    rect: [
      { x: p0.x + nx, y: p0.y + ny },
      { x: p1.x + nx, y: p1.y + ny },
      { x: p1.x - nx, y: p1.y - ny },
      { x: p0.x - nx, y: p0.y - ny },
    ],
    extIsland,
    extHole,
    islandDepth: Number.isFinite(islandDepth) ? islandDepth : extIsland * 2,
  };
}

/** The other islands in the same hole, as an exact edge grid (`self` = this island's index in `grid.loops`). */
interface SiblingIslands {
  grid: LoopEdgeGrid;
  self: number;
}

function spanCrossesObstacleLoops(a: Point2D, b: Point2D, islandPts: readonly Point2D[], siblings: SiblingIslands | null): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return false;
  // Shrink by a tiny fixed epsilon (never 4% of span length, which could skip over thin islands!)
  const epsFrac = Math.min(0.01, 1e-3 / len);
  const p0 = { x: a.x + dx * epsFrac, y: a.y + dy * epsFrac };
  const p1 = { x: a.x + dx * (1 - epsFrac), y: a.y + dy * (1 - epsFrac) };
  const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
  if (pointInPolygon(p0, islandPts) || pointInPolygon(mid, islandPts)) return true;
  for (let i = 0; i < islandPts.length; i++) {
    if (segIntersectPoint(p0, p1, islandPts[i], islandPts[(i + 1) % islandPts.length])) return true;
  }
  if (!siblings) return false;
  // Every sibling with ≥ 3 points: the span crosses one of its edges, or the span's midpoint lies inside it (F-031:
  // the grid answers both exactly without scanning all siblings' edges for every candidate).
  if (siblings.grid.segmentCrossesAny(p0, p1, (s0, s1, c, d) => segIntersectPoint(s0, s1, c, d), siblings.self)) return true;
  return siblings.grid.pointInAnyLoop(mid, siblings.self);
}

/** A candidate bridge seat on an island outline (see `islandBridgeAnchors`). */
interface BridgeAnchor {
  pt: Point2D;
  edgeClearance: number;
  arcPos: number;
  edgeDir: Point2D | null;
}

/** A candidate bridge span from island anchor `a` to target point `b` (length `d`). */
interface BridgeCandidate {
  arcPos: number;
  a: Point2D;
  b: Point2D;
  d: number;
  clearOk: boolean;
  edgeClearance: number;
  /** Chain bridges only: index of the outline the span ends on (see `chainBridgeCandidates`). */
  target?: number;
}

/**
 * Candidate bridge seats along an island outline: edge midpoints / subdivisions and vertices, each with the smooth
 * clearance on both sides and the local tangent (null at sharp corners).
 */
function islandBridgeAnchors(
  islandPts: readonly Point2D[],
  bridgeWidthMm: number,
): { anchors: BridgeAnchor[]; totalPerim: number } {
  // Build candidate anchor points along the island perimeter, including midpoints of long straight edges
  // so rectangular islands get centered full-width bridges instead of hanging half-width off corners!
  // Precompute per-edge lengths and unit tangents so we can measure smooth-curve clearance
  // across tessellated smooth arcs (up to 45 deg cumulative turn, stopping at sharp corners >= 32 deg!).
  const m = islandPts.length;
  const edgeLens: number[] = new Array(m);
  const edgeDirs: Array<Point2D | null> = new Array(m);
  for (let i = 0; i < m; i++) {
    const p0 = islandPts[i];
    const p1 = islandPts[(i + 1) % m];
    const l = dist(p0, p1);
    edgeLens[i] = l;
    edgeDirs[i] = l > 1e-6 ? { x: (p1.x - p0.x) / l, y: (p1.y - p0.y) / l } : null;
  }
  const smoothWalk = (startEdge: number, initLen: number, stepDir: 1 | -1, initTurn = 0): number => {
    let acc = initLen;
    let cur = startEdge;
    let curDir = edgeDirs[cur];
    if (!curDir) return acc;
    let cumTurn = initTurn;
    const maxLen = bridgeWidthMm * 2;
    const maxTurn = Math.PI * 0.25; // 45 deg cumulative turn cap (keeps tiny R=0.6 mm circles < 0.9 mm!)
    for (let k = 0; k < m - 1 && acc < maxLen; k++) {
      const nxt = (cur + stepDir + m) % m;
      const nxtDir = edgeDirs[nxt];
      if (!nxtDir) break;
      const dot = Math.max(-1, Math.min(1, curDir.x * nxtDir.x + curDir.y * nxtDir.y));
      if (dot < 0.85) break; // stop at sharp corner (> ~31.8 deg turn)
      const turn = Math.acos(dot);
      cumTurn += turn;
      if (cumTurn > maxTurn) break;
      acc += edgeLens[nxt];
      cur = nxt;
      curDir = nxtDir;
    }
    return acc;
  };

  const anchors: BridgeAnchor[] = [];
  let totalPerim = 0;
  for (let i = 0; i < m; i++) {
    const p0 = islandPts[i];
    const p1 = islandPts[(i + 1) % m];
    const edgeLen = edgeLens[i];
    const edgeDir = edgeDirs[i];
    // At smooth curve vertices (turn < ~31.8 deg), compute smooth-arc clearance & tangent so high-segment
    // curves remain smooth even when anchor subsampling (`stepA > 1`) lands on vertices; sharp corners stay 0!
    let vClear = 0;
    let vDir: Point2D | null = null;
    const prevIdx = (i - 1 + m) % m;
    const prevDir = edgeDirs[prevIdx];
    if (prevDir && edgeDir) {
      const vDot = Math.max(-1, Math.min(1, prevDir.x * edgeDir.x + prevDir.y * edgeDir.y));
      if (vDot >= 0.85) {
        const sx = prevDir.x + edgeDir.x;
        const sy = prevDir.y + edgeDir.y;
        const sl = Math.hypot(sx, sy);
        if (sl > 1e-6) {
          vDir = { x: sx / sl, y: sy / sl };
          const halfTurn = Math.acos(vDot) * 0.5;
          vClear = Math.min(
            smoothWalk(prevIdx, edgeLens[prevIdx], -1, halfTurn),
            smoothWalk(i, edgeLens[i], 1, halfTurn),
          );
        }
      }
    }
    // Subtract 1e-6 before ceil so exact multiples like 6.0 / 2.0 don't flip 3 -> 4 under float rotation!
    const subdivs = Math.max(1, Math.min(8, Math.ceil(edgeLen / Math.max(bridgeWidthMm, 1) - 1e-6)));
    if (subdivs === 1) {
      // Measure smooth-arc clearance across adjacent smooth chords so tessellated curves (capsules, D-counters)
      // recognize their full smooth arc clearance while sharp rectangle corners remain 0!
      const smoothHalf = Math.min(smoothWalk(i, edgeLen * 0.5, -1), smoothWalk(i, edgeLen * 0.5, 1));
      anchors.push({
        pt: { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 },
        edgeClearance: smoothHalf,
        arcPos: totalPerim + edgeLen * 0.5,
        edgeDir,
      });
      anchors.push({ pt: p0, edgeClearance: vClear, arcPos: totalPerim, edgeDir: vDir });
    } else {
      for (let k = 1; k < subdivs; k++) {
        const t = k / subdivs;
        const pt = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
        const clear = Math.min(smoothWalk(i, edgeLen * t, -1), smoothWalk(i, edgeLen * (1 - t), 1));
        anchors.push({ pt, edgeClearance: clear, arcPos: totalPerim + edgeLen * t, edgeDir });
      }
      anchors.push({ pt: p0, edgeClearance: vClear, arcPos: totalPerim, edgeDir: vDir });
    }
    totalPerim += edgeLen;
  }

  return { anchors, totalPerim };
}

/** Sort candidates best first: centered edge seats, then near-shortest, then most clearance, then shortest. */
function rankBridgeCandidates(pool: BridgeCandidate[]): void {
  // Always prioritize centered edge anchors (`clearOk === true`) over corner overhangs whenever any
  // centered anchor exists in `pool`, computing `minD` within the `clearOk` subset so a nearby corner
  // can never lock out centered full-width bridges!
  const hasClear = pool.some((c) => c.clearOk);
  let minD = Infinity;
  for (const c of pool) {
    if (hasClear && !c.clearOk) continue;
    if (c.d < minD) minD = c.d;
  }
  const nearMinLimit = minD + 0.25;
  pool.sort((p, q) => {
    if (hasClear && p.clearOk !== q.clearOk) return p.clearOk ? -1 : 1;
    const pNear = p.d <= nearMinLimit;
    const qNear = q.d <= nearMinLimit;
    if (pNear !== qNear) return pNear ? -1 : 1;
    if (pNear && qNear && Math.abs(q.edgeClearance - p.edgeClearance) > 1e-4) {
      return q.edgeClearance - p.edgeClearance;
    }
    return p.d - q.d;
  });
}

function findBestBridgeSpans(
  islandPts: readonly Point2D[],
  holePts: readonly Point2D[],
  bridgeWidthMm: number,
  desiredCount: 1 | 2,
  siblings: SiblingIslands | null = null,
  /** Exact nearest-edge index over `holePts` (same answer as the scan below, built once per hole). */
  holeIndex: NearestLoopEdge | null = null,
): Array<{ a: Point2D; b: Point2D }> {
  const { anchors, totalPerim } = islandBridgeAnchors(islandPts, bridgeWidthMm);
  const stepA = Math.max(1, Math.floor(anchors.length / 144));
  const hLen = holePts.length;
  const islandBands = holeIndex ? new PolygonBands(islandPts) : null;

  // Evaluate distance from candidate island anchors to EVERY real edge of the enclosing hole boundary
  // (never chord-skipping `holePts` with a stride, which could target phantom chords in empty void!).
  const candidates: BridgeCandidate[] = [];
  for (let i = 0; i < anchors.length; i += stepA) {
    const anc = anchors[i];
    const pi = anc.pt;
    let bestD = Infinity;
    let bestB: Point2D = holePts[0];
    if (holeIndex) {
      // Same two filters as the scan below (both must pass, so the cheap angle test goes first).
      const hit = holeIndex.nearest(pi, 1e-3, pointToSegDist, (res) => {
        const ux = (res.closest.x - pi.x) / res.d;
        const uy = (res.closest.y - pi.y) / res.d;
        if (anc.edgeDir && Math.abs(ux * anc.edgeDir.y - uy * anc.edgeDir.x) < 0.35) return false;
        const epsIn = Math.min(1e-3, res.d * 0.01);
        return !islandBands!.contains({ x: pi.x + ux * epsIn, y: pi.y + uy * epsIn });
      });
      if (hit) {
        bestD = hit.res.d;
        bestB = hit.res.closest;
      }
    }
    for (let h = 0; !holeIndex && h < hLen; h++) {
      const h1 = holePts[h];
      const h2 = holePts[(h + 1) % hLen];
      if (bestD < Infinity) {
        if (
          (h1.x > pi.x + bestD && h2.x > pi.x + bestD) ||
          (h1.x < pi.x - bestD && h2.x < pi.x - bestD) ||
          (h1.y > pi.y + bestD && h2.y > pi.y + bestD) ||
          (h1.y < pi.y - bestD && h2.y < pi.y - bestD)
        ) {
          continue;
        }
      }
      const res = pointToSegDist(pi, h1, h2);
      if (res.d <= 1e-3 || res.d >= bestD) continue;
      const ux = (res.closest.x - pi.x) / res.d;
      const uy = (res.closest.y - pi.y) / res.d;
      // Ignore hole points that require shooting inward through the island or grazing along its own edge!
      const epsIn = Math.min(1e-3, res.d * 0.01);
      if (pointInPolygon({ x: pi.x + ux * epsIn, y: pi.y + uy * epsIn }, islandPts)) continue;
      if (anc.edgeDir) {
        const sinAngle = Math.abs(ux * anc.edgeDir.y - uy * anc.edgeDir.x);
        if (sinAngle < 0.35) continue;
      }
      bestD = res.d;
      bestB = res.closest;
    }
    if (Number.isFinite(bestD) && bestD > 1e-3 && !spanCrossesObstacleLoops(pi, bestB, islandPts, siblings)) {
      let effClear = anc.edgeClearance;
      if (anc.edgeDir && anc.edgeClearance > 0) {
        const ux = (bestB.x - pi.x) / bestD;
        const uy = (bestB.y - pi.y) / bestD;
        const sinAngle = Math.abs(ux * anc.edgeDir.y - uy * anc.edgeDir.x);
        effClear = anc.edgeClearance * sinAngle;
      }
      candidates.push({
        arcPos: anc.arcPos,
        a: pi,
        b: bestB,
        d: bestD,
        clearOk: effClear >= bridgeWidthMm * 0.45,
        edgeClearance: effClear,
      });
    }
  }
  if (candidates.length === 0) return [];
  rankBridgeCandidates(candidates);

  const first = candidates[0];
  const out: Array<{ a: Point2D; b: Point2D }> = [{ a: first.a, b: first.b }];

  if (desiredCount === 2 && totalPerim >= bridgeWidthMm * 5) {
    // Pick a second bridge on the opposite side of the island (at least 30% of perimeter away),
    // ranking opposite-side candidates with the exact same near-shortest + centered-edge priority
    // so Bridge #2 never hangs off a corner by float jitter!
    const minArcGap = totalPerim * 0.3;
    const secondPool = candidates.filter((c) => {
      const rawDiff = Math.abs(c.arcPos - first.arcPos);
      const arcDist = Math.min(rawDiff, totalPerim - rawDiff);
      return arcDist >= minArcGap && dist(c.a, first.a) >= bridgeWidthMm * 2.2;
    });
    if (secondPool.length > 0) {
      rankBridgeCandidates(secondPool);
      out.push({ a: secondPool[0].a, b: secondPool[0].b });
    }
  }
  return out;
}

/**
 * Chain-bridge candidates for an island that has no bridge to the hole edge (`holdInnerIslands`): spans straight out
 * from its outline along the outward normal to the first outline they meet. `grid` holds the hole's islands followed
 * by the hole edge; `self` is this island's index in it. A span is kept only when both long sides of the bridge also
 * reach that outline without crossing any other one, so a bridge never cuts through a third island. The result does
 * not depend on which outlines are held yet: the caller picks among the candidates whose `target` is held.
 */
function chainBridgeCandidates(
  islandPts: readonly Point2D[],
  bridgeWidthMm: number,
  grid: LoopEdgeGrid,
  self: number,
): { candidates: BridgeCandidate[]; totalPerim: number } {
  const { anchors, totalPerim } = islandBridgeAnchors(islandPts, bridgeWidthMm);
  const stepA = Math.max(1, Math.floor(anchors.length / 144));
  const hw = bridgeWidthMm * 0.5;
  const candidates: BridgeCandidate[] = [];
  // Scratch points reused for every probe (no allocation per anchor).
  const probe = { x: 0, y: 0 };
  const dir = { x: 0, y: 0 };
  const s0 = { x: 0, y: 0 };
  const s1 = { x: 0, y: 0 };
  for (let i = 0; i < anchors.length; i += stepA) {
    const anc = anchors[i];
    const t = anc.edgeDir;
    if (!t) continue; // sharp corner: no well-defined outward direction
    const a = anc.pt;
    dir.x = -t.y;
    dir.y = t.x;
    probe.x = a.x + dir.x * 1e-3;
    probe.y = a.y + dir.y * 1e-3;
    if (grid.pointInLoop(probe, self)) {
      dir.x = -dir.x;
      dir.y = -dir.y;
    }
    const d = grid.rayFirstHitLoop(a, dir, 1e-6);
    const target = grid.hitLoop;
    if (!Number.isFinite(d) || d <= 1e-3 || target < 0 || target === self) continue;
    let sidesClear = true;
    for (let side = 1; side >= -1; side -= 2) {
      s0.x = a.x + t.x * hw * side;
      s0.y = a.y + t.y * hw * side;
      s1.x = s0.x + dir.x * d;
      s1.y = s0.y + dir.y * d;
      if (grid.segmentCrossesAny(s0, s1, segIntersectPoint, self, target)) {
        sidesClear = false;
        break;
      }
    }
    if (!sidesClear) continue;
    candidates.push({
      arcPos: anc.arcPos,
      a,
      b: { x: a.x + dir.x * d, y: a.y + dir.y * d },
      d,
      clearOk: anc.edgeClearance >= bridgeWidthMm * 0.45,
      edgeClearance: anc.edgeClearance,
      target,
    });
  }
  return { candidates, totalPerim };
}

/** True when one of the convex bridge `rects` overlaps the outline of `isl` (edges cross, or one lies inside the other). */
function overlapsAnyRect(isl: { pts: readonly Point2D[]; bbox: BBox }, rects: readonly Point2D[][]): boolean {
  const pts = isl.pts;
  const m = pts.length;
  for (const r of rects) {
    const rb = bboxOfPts(r);
    if (!rb || !bboxesOverlap(rb, isl.bbox)) continue;
    for (let e = 0; e < r.length; e++) {
      const r0 = r[e];
      const r1 = r[(e + 1) % r.length];
      for (let i = 0; i < m; i++) {
        if (segIntersectPoint(r0, r1, pts[i], pts[(i + 1) % m])) return true;
      }
    }
    if (pointInPolygon(r[0], pts) || pointInPolygon(pts[0], r)) return true;
  }
  return false;
}

/**
 * The union of small convex polygons (bridge rectangles) as disjoint loops: rectangles whose boxes overlap are
 * grouped and united one by one within the group; the rest pass through unchanged.
 */
function unionOverlappingRects(rects: Point2D[][]): Point2D[][] {
  const n = rects.length;
  const boxes = rects.map((r) => bboxOfPts(r));
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let i = 0; i < n; i++) {
    const bi = boxes[i];
    if (!bi) continue;
    for (let j = i + 1; j < n; j++) {
      const bj = boxes[j];
      if (bj && bboxesOverlap(bi, bj, 1e-6)) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const g = groups.get(root);
    if (g) g.push(i);
    else groups.set(root, [i]);
  }
  const out: Point2D[][] = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      out.push(rects[g[0]]);
      continue;
    }
    let acc: Point2D[][] = [rects[g[0]]];
    for (let k = 1; k < g.length; k++) acc = booleanLoops2D(acc, [rects[g[k]]], 'union');
    out.push(...acc);
  }
  return out;
}

/**
 * Pick up to `desiredCount` chain bridges from `pool` (candidates whose target is held), with the same ranking and
 * opposite-side rule for the second bridge as `findBestBridgeSpans`.
 */
function pickChainBridgeSpans(
  pool: BridgeCandidate[],
  totalPerim: number,
  bridgeWidthMm: number,
  desiredCount: 1 | 2,
): BridgeCandidate[] {
  if (pool.length === 0) return [];
  rankBridgeCandidates(pool);
  const first = pool[0];
  const out = [first];
  if (desiredCount === 2 && totalPerim >= bridgeWidthMm * 5) {
    const minArcGap = totalPerim * 0.3;
    const secondPool = pool.filter((c) => {
      const rawDiff = Math.abs(c.arcPos - first.arcPos);
      const arcDist = Math.min(rawDiff, totalPerim - rawDiff);
      return arcDist >= minArcGap && dist(c.a, first.a) >= bridgeWidthMm * 2.2;
    });
    if (secondPool.length > 0) {
      rankBridgeCandidates(secondPool);
      out.push(secondPool[0]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// SVG Preview Helper
// ---------------------------------------------------------------------------------------------

function fmtSvg(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : '0';
}

/**
 * Quick lower-bound estimate of `entityToPreviewD` length (no string built): ~28 chars per straight edge, up to
 * 4 × ~62 chars per bulged edge. Used to skip outlines that obviously cannot fit; the hard limit is `maxChars`.
 */
function estimatePreviewDChars(e: CadEntity): number {
  if (e.type === 'polyline') {
    let n = 16;
    for (const v of e.vertices) n += v.bulge && Math.abs(v.bulge) > 1e-6 ? 62 : 28;
    return n;
  }
  if (e.type === 'spline') return 16 + e.points.length * 28;
  return 256;
}

/**
 * SVG path data for one entity. `maxChars`: hard size limit — serialisation stops (and returns '') as soon as the
 * path would exceed it, so a dense outline never allocates more than the remaining budget.
 */
export function entityToPreviewD(e: CadEntity, tolMm = 0.08, maxChars = Infinity): string {
  const d = entityToPreviewDRaw(e, tolMm, maxChars);
  // Analytic primitives (line / circle / arc / ellipse) are short and built in one go; the limit still holds for them.
  return d.length > maxChars ? '' : d;
}

function entityToPreviewDRaw(e: CadEntity, tolMm: number, maxChars: number): string {
  switch (e.type) {
    case 'line':
      return `M${fmtSvg(e.p1.x)} ${fmtSvg(e.p1.y)}L${fmtSvg(e.p2.x)} ${fmtSvg(e.p2.y)}`;
    case 'circle': {
      const { x, y } = e.center;
      const r = e.radius;
      const rs = fmtSvg(r);
      return (
        `M${fmtSvg(x + r)} ${fmtSvg(y)}` +
        `A${rs} ${rs} 0 0 1 ${fmtSvg(x)} ${fmtSvg(y + r)}` +
        `A${rs} ${rs} 0 0 1 ${fmtSvg(x - r)} ${fmtSvg(y)}` +
        `A${rs} ${rs} 0 0 1 ${fmtSvg(x)} ${fmtSvg(y - r)}` +
        `A${rs} ${rs} 0 0 1 ${fmtSvg(x + r)} ${fmtSvg(y)}Z`
      );
    }
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      const { x, y } = e.center;
      const r = e.radius;
      const rs = fmtSvg(r);
      if (isArcFullCircle(e)) {
        return (
          `M${fmtSvg(x + r)} ${fmtSvg(y)}` +
          `A${rs} ${rs} 0 0 1 ${fmtSvg(x)} ${fmtSvg(y + r)}` +
          `A${rs} ${rs} 0 0 1 ${fmtSvg(x - r)} ${fmtSvg(y)}` +
          `A${rs} ${rs} 0 0 1 ${fmtSvg(x)} ${fmtSvg(y - r)}` +
          `A${rs} ${rs} 0 0 1 ${fmtSvg(x + r)} ${fmtSvg(y)}Z`
        );
      }
      // Split circular arcs into <= 90 deg sub-arcs to avoid the W3C F.6.5 180 deg antipodal singularity
      const segs = Math.max(1, Math.ceil(sweep / (Math.PI * 0.5)));
      let d = `M${fmtSvg(x + r * Math.cos(s))} ${fmtSvg(y + r * Math.sin(s))}`;
      for (let i = 1; i <= segs; i++) {
        const ang = s + (sweep * i) / segs;
        d += `A${rs} ${rs} 0 0 1 ${fmtSvg(x + r * Math.cos(ang))} ${fmtSvg(y + r * Math.sin(ang))}`;
      }
      return d;
    }
    case 'polyline': {
      const v = e.vertices;
      if (v.length === 0) return '';
      let d = `M${fmtSvg(v[0].x)} ${fmtSvg(v[0].y)}`;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        if (d.length > maxChars) return '';
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a.bulge && Math.abs(a.bulge) > 1e-6) {
          const theta = 4 * Math.atan(a.bulge);
          const chord = dist(a, b);
          const sinH = Math.sin(Math.abs(theta) * 0.5);
          if (chord > 1e-6 && sinH > 1e-6) {
            const r = chord / (2 * sinH);
            const sweepFlag = a.bulge > 0 ? 1 : 0;
            if (Math.abs(theta) > Math.PI * 0.75) {
              const ux = (b.x - a.x) / chord;
              const uy = (b.y - a.y) / chord;
              const ap = (chord * 0.5) * ((1 - a.bulge * a.bulge) / (2 * a.bulge));
              const cx = (a.x + b.x) * 0.5 - uy * ap;
              const cy = (a.y + b.y) * 0.5 + ux * ap;
              const a0 = Math.atan2(a.y - cy, a.x - cx);
              const segs = Math.ceil(Math.abs(theta) / (Math.PI * 0.5));
              const rs = fmtSvg(r);
              for (let k = 1; k <= segs; k++) {
                const pt = k === segs ? b : { x: cx + r * Math.cos(a0 + (theta * k) / segs), y: cy + r * Math.sin(a0 + (theta * k) / segs) };
                d += `A${rs} ${rs} 0 0 ${sweepFlag} ${fmtSvg(pt.x)} ${fmtSvg(pt.y)}`;
              }
            } else {
              d += `A${fmtSvg(r)} ${fmtSvg(r)} 0 0 ${sweepFlag} ${fmtSvg(b.x)} ${fmtSvg(b.y)}`;
            }
          } else {
            d += `L${fmtSvg(b.x)} ${fmtSvg(b.y)}`;
          }
        } else {
          d += `L${fmtSvg(b.x)} ${fmtSvg(b.y)}`;
        }
      }
      if (d.length + (e.closed ? 1 : 0) > maxChars) return '';
      return e.closed ? `${d}Z` : d;
    }
    case 'ellipse': {
      if (e.rx <= 1e-6 || e.ry <= 1e-6) return '';
      const cosR = Math.cos(e.rotation);
      const sinR = Math.sin(e.rotation);
      const rotDeg = fmtSvg((e.rotation * 180) / Math.PI);
      const rxs = fmtSvg(e.rx);
      const rys = fmtSvg(e.ry);
      const ptAt = (t: number): Point2D => {
        const lx = e.rx * Math.cos(t);
        const ly = e.ry * Math.sin(t);
        return {
          x: e.center.x + lx * cosR - ly * sinR,
          y: e.center.y + lx * sinR + ly * cosR,
        };
      };
      // Emit <= 90 deg quarter-ellipse A arcs so W3C F.6.5 endpoint-to-center math stays strictly away from
      // the 180 deg antipodal sqrt(1 - lambda) singularity across all rotations and aspect ratios!
      if (isEllipseFullCircle(e)) {
        const p0 = ptAt(0);
        const p1 = ptAt(Math.PI * 0.5);
        const p2 = ptAt(Math.PI);
        const p3 = ptAt(Math.PI * 1.5);
        return (
          `M${fmtSvg(p0.x)} ${fmtSvg(p0.y)}` +
          `A${rxs} ${rys} ${rotDeg} 0 1 ${fmtSvg(p1.x)} ${fmtSvg(p1.y)}` +
          `A${rxs} ${rys} ${rotDeg} 0 1 ${fmtSvg(p2.x)} ${fmtSvg(p2.y)}` +
          `A${rxs} ${rys} ${rotDeg} 0 1 ${fmtSvg(p3.x)} ${fmtSvg(p3.y)}` +
          `A${rxs} ${rys} ${rotDeg} 0 1 ${fmtSvg(p0.x)} ${fmtSvg(p0.y)}Z`
        );
      }
      const s = e.startAngle ?? 0;
      const sweep = ellipseCcwSweep(e);
      const segs = Math.max(1, Math.ceil(sweep / (Math.PI * 0.5)));
      const pStart = ptAt(s);
      let d = `M${fmtSvg(pStart.x)} ${fmtSvg(pStart.y)}`;
      for (let i = 1; i <= segs; i++) {
        const pt = ptAt(s + (sweep * i) / segs);
        d += `A${rxs} ${rys} ${rotDeg} 0 1 ${fmtSvg(pt.x)} ${fmtSvg(pt.y)}`;
      }
      return d;
    }
    default: {
      const sampled = sampleEntityPoints(e, tolMm);
      if (sampled.pts.length < 2) return '';
      // Each sampled point costs at least ~4 chars ("Lx y"); bail early when even that cannot fit.
      if (sampled.pts.length * 4 > maxChars) return '';
      // Built incrementally so the string never grows past the remaining budget.
      let out = `M${fmtSvg(sampled.pts[0].x)} ${fmtSvg(sampled.pts[0].y)}`;
      for (let i = 1; i < sampled.pts.length; i++) {
        if (out.length > maxChars) return '';
        out += `L${fmtSvg(sampled.pts[i].x)} ${fmtSvg(sampled.pts[i].y)}`;
      }
      if (sampled.closed) out += 'Z';
      return out.length > maxChars ? '' : out;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Main Conversion Pipeline
// ---------------------------------------------------------------------------------------------

const VECTOR_TYPES = new Set(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);

function styleEntityForRole(e: CadEntity, role: Exclude<AiLaserRole, 'ignore'>): CadEntity {
  const st = AI_LASER_LAYER_STYLES[role];
  return {
    ...e,
    layer: st.name,
    color: st.color,
    colorAci: st.aci,
    linetype: 'CONTINUOUS',
    lineweight: role === 'cut' ? 0.1 : 0.15,
    visible: true,
  };
}

/**
 * Warning for what a cleanup step left behind: self-intersections, CUT crossings or floating islands. When the option
 * that should have fixed it is already on (`optionOn`), it says the option was not enough instead of "enable …".
 */
/** Warning for holes smaller than the sheet thickness or the standard limit (K5). Sizes in mm, smallest first. */
export function aiLaserSmallHoleWarning(
  count: number,
  sizesMm: readonly number[],
  limitMm: number,
  from: 'thickness' | 'standard',
  lang: import('@core/i18n').AppLanguage = 'en',
): string {
  const fmt = (v: number) => new Intl.NumberFormat(lang === 'zh' ? 'zh-CN' : lang === 'no' ? 'nb' : lang === 'pt' ? 'pt-BR' : lang, { maximumFractionDigits: 2 }).format(v);
  const shownSizes = sizesMm.slice(0, 4).map((v) => `Ø${fmt(v)}`).join(', ') + (sizesMm.length > 4 ? ' …' : '');
  const vars = { count, sizes: shownSizes, limit: fmt(limitMm) };
  if (from === 'thickness') {
    return count === 1
      ? trFmt('1 hole is smaller than the {limit} mm sheet thickness ({sizes} mm). It may not cut cleanly. It is kept; check it before cutting.', vars, lang)
      : trFmt('{count} holes are smaller than the {limit} mm sheet thickness ({sizes} mm). They may not cut cleanly. They are kept; check them before cutting.', vars, lang);
  }
  return count === 1
    ? trFmt('1 hole is smaller than {limit} mm ({sizes} mm), the standard limit. It is kept. Enter the sheet thickness to check holes against it.', vars, lang)
    : trFmt('{count} holes are smaller than {limit} mm ({sizes} mm), the standard limit. They are kept. Enter the sheet thickness to check holes against it.', vars, lang);
}

export function aiLaserLeftoverWarning(kind: 'self-x' | 'crossing' | 'island', n: number, optionOn: boolean, da: boolean): string {
  const pl = (en1: string, enN: string, da1: string, daN: string) => `${n} ${da ? (n === 1 ? da1 : daN) : n === 1 ? en1 : enN}`;
  const remain = n === 1 ? 'remains' : 'remain';
  if (kind === 'self-x') {
    const what = pl('self-intersecting closed CUT contour', 'self-intersecting closed CUT contours', 'selvskærende lukket CUT-kontur', 'selvskærende lukkede CUT-konturer');
    if (da) return optionOn ? `${what} tilbage, selv efter "Ret selvskæring" — se markeringerne, og ret dem selv før skæring.` : `${what} tilbage — aktivér "Ret selvskæring" for ren laserskæring.`;
    return optionOn
      ? `${what} ${remain} even after "Repair self-X" — see the marked spots and fix them by hand before cutting.`
      : `${what} ${remain} — enable "Repair self-X" for clean laser cutting.`;
  }
  if (kind === 'crossing') {
    const what = pl('overlapping CUT crossing', 'overlapping CUT crossings', 'overlappende CUT-kryds', 'overlappende CUT-kryds');
    if (da) return optionOn ? `${what} tilbage, selv efter "Saml overlappende snit" — se markeringerne, og ret dem selv for at undgå fejlskæring.` : `${what} tilbage — aktivér "Saml overlappende snit" for at undgå fejlskæring.`;
    return optionOn
      ? `${what} ${remain} even after "Merge overlapping cuts" — see the marked spots and fix them by hand to prevent destructive cross-cuts.`
      : `${what} ${remain} — enable "Merge overlapping cuts" (Same Layer or All Cut Layers) to prevent destructive cross-cuts.`;
  }
  const what = pl('floating inner island', 'floating inner islands', 'løs indre ø', 'løse indre øer');
  if (da) return optionOn ? `${what} holdes ikke af de automatiske stensil-broer og falder ud ved skæring — se markeringerne, og flyt dem til SCORE/ENGRAVE eller tegn selv en bro.` : `${what} falder ud ved skæring — aktivér "Auto stensil-broer" eller flyt øer til SCORE/ENGRAVE.`;
  return optionOn
    ? `${what} could not be held by the automatic stencil bridges and will drop out when cut — see the marked spots, and move them to SCORE/ENGRAVE or draw a bridge yourself.`
    : `${what} will drop out when cut — enable "Auto stencil bridges" or move islands to SCORE/ENGRAVE.`;
}

export function prepareAiForLaser(
  doc: CadDocument,
  options: AiLaserOptions = getAiLaserPreset('auto'),
  scopeIds?: ReadonlySet<string> | null,
  lang: import('@core/i18n').AppLanguage = 'en',
  onProgress?: (p: AiLaserProgress) => void,
): AiLaserResult {
  doc = withoutSurfaceMarks(doc);
  const target = options.targetWidthMm;
  const aimed = !!target && target > 0;
  // With a target width up to three passes can run; each gets its own third of the progress bar.
  const passProgress = (pass: number): ((p: AiLaserProgress) => void) | undefined =>
    !onProgress ? undefined : !aimed ? onProgress : (p) => onProgress({ ...p, fraction: (pass + p.fraction) / 3 });
  const first = prepareAiForLaserPass(doc, options, scopeIds, lang, null, passProgress(0));
  if (!target || !aimed) return first;
  const widthOf = (r: AiLaserResult): number => {
    const box = r.preview.cutBBox ?? r.preview.outputBBox;
    return box ? box.maxX - box.minX : 0;
  };
  // The width is scaled before the mm-based repairs; when a repair then changes the outer extent (e.g. Laser-Heal
  // blunts a sharp outer tip), aim the scale again so the FINISHED part has the typed width (UX test R1). A repair
  // whose outcome itself depends on the scale (a stray speck far away is removed at one scale and kept at another)
  // can make that impossible: then keep the closest result and say so instead of claiming the target (council R1).
  let best = first;
  let bestW = widthOf(first);
  let ref = target;
  let w = bestW;
  for (let pass = 0; pass < 2 && w > 1e-3 && Math.abs(w - target) > 0.01; pass++) {
    ref = (ref * target) / w;
    const next = prepareAiForLaserPass(doc, options, scopeIds, lang, ref, passProgress(pass + 1));
    w = widthOf(next);
    if (Math.abs(w - target) < Math.abs(bestW - target)) {
      best = next;
      bestW = w;
    }
  }
  if (bestW > 1e-3 && Math.abs(bestW - target) > Math.max(0.01, target * 0.001)) {
    const msg = trFmt(
      "Target width {v0} mm could not be met exactly: the result is {v1} mm wide. A small item far from the design (e.g. a stray dot) changes the size — remove it, or select only the design.",
      { v0: target, v1: Math.round(bestW * 10) / 10 },
      lang,
    );
    // Drop the "scaled to target width" note (it would claim a width the part does not have); the warning says it
    // once, under ⚠ (council R2: it showed twice, once with a ✓).
    const scaledIdx = best.scaleNoteIdx ?? -1;
    if (scaledIdx >= 0) {
      best.notes.splice(scaledIdx, 1);
      best.noteLinks.splice(scaledIdx, 1);
      best.scaleNoteIdx = undefined;
    }
    best.warnings.push(msg);
  }
  return best;
}

function prepareAiForLaserPass(
  doc: CadDocument,
  options: AiLaserOptions,
  scopeIds: ReadonlySet<string> | null | undefined,
  lang: import('@core/i18n').AppLanguage,
  /** Scale reference width for the second pass (null = `options.targetWidthMm`). */
  scaleWidthMm: number | null,
  onProgress?: (p: AiLaserProgress) => void,
): AiLaserResult {
  const da = lang === 'da';
  const progress = (step: number, within = 0): void => {
    if (onProgress) onProgress(aiLaserProgressAt(step, within));
  };
  const warnings: string[] = [];
  const notes: string[] = [];
  const toMm = unitToMmFactor(doc.settings.units);
  const sampleTol = Math.max(0.005, options.curveToleranceMm);
  const curveSampleTol = Math.min(0.01, sampleTol * 0.25);

  progress(1);
  // 1. Flatten top-level entities (resolve inserts & regions to world vectors, convert to mm if needed)
  interface RawItem {
    entity: CadEntity;
    sourceLayer: string;
    layerVisible: boolean;
    childLayerVisible: boolean;
    parentLayer?: string;
    parentExcluded?: boolean;
    hiddenByNestedInsert?: boolean;
    nestedOverrideRole?: AiLaserRole;
    isTextOrAnno: boolean;
  }

  const rawItems: RawItem[] = [];
  const layerStats = new Map<
    string,
    { visible: boolean; color: string; entityCount: number; closedCount: number; openCount: number; textCount: number; colors: Map<string, number> }
  >();

  const touchLayer = (name: string) => {
    let st = layerStats.get(name);
    if (!st) {
      const l = getLayer(doc, name);
      st = {
        visible: l ? l.visible && !l.frozen : true,
        color: l?.color ?? '#e6edf3',
        entityCount: 0,
        closedCount: 0,
        openCount: 0,
        textCount: 0,
        colors: new Map(),
      };
      layerStats.set(name, st);
    }
    return st;
  };

  const pushRaw = (
    e: CadEntity,
    sourceLayer: string,
    layerVisible: boolean,
    childLayerVisible: boolean,
    parentLayer?: string,
    parentExcluded?: boolean,
    hiddenByNestedInsert?: boolean,
    nestedOverrideRole?: AiLaserRole,
  ) => {
    if (e.visible === false) return;
    // Expand Region entities (both top-level AND inside exploded block inserts!) into closed polylines
    if (e.type === 'region') {
      for (const loop of e.loops) {
        if (loop.length < 3) continue;
        const pl: PolylineEntity = {
          id: createId(),
          type: 'polyline',
          layer: sourceLayer,
          color: e.color,
          colorAci: e.colorAci,
          linetype: 'CONTINUOUS',
          lineweight: e.lineweight,
          ltscale: 1,
          visible: true,
          vertices: loop.map((p) => ({ x: p.x, y: p.y })),
          closed: true,
        };
        pushRaw(
          pl,
          sourceLayer,
          layerVisible,
          childLayerVisible,
          parentLayer,
          parentExcluded,
          hiddenByNestedInsert,
          nestedOverrideRole,
        );
      }
      return;
    }
    const st = touchLayer(sourceLayer);
    st.entityCount++;
    const col = e.color && e.color !== 'BYLAYER' ? e.color : st.color;
    st.colors.set(col, (st.colors.get(col) ?? 0) + 1);

    if (VECTOR_TYPES.has(e.type)) {
      const scaled = Math.abs(toMm - 1) > 1e-9 ? scaleEntity(e, toMm, { x: 0, y: 0 }) : e;
      if (isEntityClosed(scaled)) st.closedCount++;
      else st.openCount++;
      rawItems.push({
        entity: scaled,
        sourceLayer,
        layerVisible,
        childLayerVisible,
        parentLayer,
        parentExcluded,
        hiddenByNestedInsert,
        nestedOverrideRole,
        isTextOrAnno: false,
      });
    } else {
      st.textCount++;
      rawItems.push({
        entity: e,
        sourceLayer,
        layerVisible,
        childLayerVisible,
        parentLayer,
        parentExcluded,
        hiddenByNestedInsert,
        nestedOverrideRole,
        isTextOrAnno: true,
      });
    }
  };

  // Collect ONLY blocks actually referenced by active top-level entities (respecting `scopeIds` & visibility),
  // computing exact nesting depth for each nested INSERT so:
  // 1) Unreferenced blocks NEVER leak hidden layers into `result.layers`
  // 2) Hidden/ignored nested INSERTs propagate through `clipPolygon`
  // 3) Explicit nested `layerRoles` overrides apply in deterministic outermost->innermost depth order
  //    (completely independent of `doc.blocks` key order, and letting inner `'cut'` override outer `'engrave'`!).
  const collectReachableNestedInserts = (
    rootBlockName: string,
  ): {
    hiddenKeys: Set<string>;
    overrideByDepth: Map<number, Map<AiLaserRole, Set<string>>>;
  } => {
    const hiddenKeys = new Set<string>();
    const overrideByDepth = new Map<number, Map<AiLaserRole, Set<string>>>();
    const visit = (bName: string, depth: number, ancestors: Set<string>) => {
      if (depth > 12 || ancestors.has(bName)) return;
      const blk = doc.blocks[bName];
      if (!blk) return;
      const nextAnc = new Set(ancestors);
      nextAnc.add(bName);
      for (let ei = 0; ei < blk.entities.length; ei++) {
        const be = blk.entities[ei];
        if (be.type !== 'insert' || be.visible === false) continue;
        if (be.layer !== '0') {
          const bl = getLayer(doc, be.layer);
          const ov = options.layerRoles[be.layer];
          touchLayer(be.layer);
          const key = `${bName}\0${ei}`;
          if (skipLaserLayer(bl, ov, options)) {
            hiddenKeys.add(key);
          } else if (ov && ov !== 'auto') {
            let roleMap = overrideByDepth.get(depth);
            if (!roleMap) {
              roleMap = new Map();
              overrideByDepth.set(depth, roleMap);
            }
            let keySet = roleMap.get(ov);
            if (!keySet) {
              keySet = new Set();
              roleMap.set(ov, keySet);
            }
            keySet.add(key);
          }
        }
        visit(be.blockName, depth + 1, nextAnc);
      }
    };
    visit(rootBlockName, 1, new Set());
    return { hiddenKeys, overrideByDepth };
  };

  const makeFlaggedDoc = (keysToHide: ReadonlySet<string>): CadDocument => {
    const nextBlocks: typeof doc.blocks = {};
    for (const [bName, blk] of Object.entries(doc.blocks)) {
      let changed = false;
      const ents = blk.entities.map((be, ei) => {
        if (be.type === 'insert' && be.visible !== false && keysToHide.has(`${bName}\0${ei}`)) {
          changed = true;
          return { ...be, visible: false };
        }
        return be;
      });
      nextBlocks[bName] = changed ? { ...blk, entities: ents } : blk;
    }
    return { ...doc, blocks: nextBlocks };
  };

  for (const e of doc.entities) {
    if (e.isoLinkId || (scopeIds && !scopeIds.has(e.id))) continue;
    if (e.visible === false) continue;
    const l = getLayer(doc, e.layer);
    const lVis = l ? l.visible && !l.frozen : true;

    if (e.type === 'insert') {
      try {
        const exploded = explodeEntity(e, doc);
        if (exploded && exploded.length > 0) {
          if (!lVis || l?.printable === false || e.layer !== '0') touchLayer(e.layer);
          const { hiddenKeys, overrideByDepth } = collectReachableNestedInserts(e.blockName);
          const visChecked = hiddenKeys.size > 0 ? explodeEntity(e, makeFlaggedDoc(hiddenKeys)) : null;
          // Evaluate nested overrides strictly shallowest -> deepest so innermost ancestor ALWAYS wins!
          const depthsAsc = Array.from(overrideByDepth.keys()).sort((a, b) => a - b);
          const childNestedOverride: Array<AiLaserRole | undefined> = new Array(exploded.length).fill(undefined);
          for (const d of depthsAsc) {
            const roleMap = overrideByDepth.get(d)!;
            for (const [ovRole, keySet] of roleMap.entries()) {
              const ovExploded = explodeEntity(e, makeFlaggedDoc(keySet));
              if (!ovExploded || ovExploded.length !== exploded.length) continue;
              for (let ci = 0; ci < exploded.length; ci++) {
                if (ovExploded[ci].visible === false && exploded[ci].visible !== false) {
                  childNestedOverride[ci] = ovRole;
                }
              }
            }
          }
          const parentExcluded = skipLaserLayer(l, options.layerRoles[e.layer], options);
          for (let ci = 0; ci < exploded.length; ci++) {
            const child = exploded[ci];
            const childLayer = child.layer === '0' ? e.layer : child.layer;
            const cl = getLayer(doc, childLayer);
            const childOwnVis = cl ? cl.visible && !cl.frozen : true;
            const nestedHiddenByLayer =
              visChecked && visChecked.length === exploded.length
                ? visChecked[ci].visible === false && child.visible !== false
                : false;
            const cVis = lVis && !nestedHiddenByLayer && childOwnVis;
            pushRaw(
              child,
              childLayer,
              cVis,
              childOwnVis,
              e.layer,
              parentExcluded,
              nestedHiddenByLayer,
              childNestedOverride[ci],
            );
          }
          continue;
        }
      } catch {
        /* fall through */
      }
    }
    pushRaw(e, e.layer, lVis, lVis);
  }

  progress(2);
  // 2. Compute layer info & auto/effective role
  const layers: AiLaserLayerInfo[] = [];
  const layerRoleMap = new Map<string, AiLaserRole>();
  for (const [name, st] of layerStats.entries()) {
    let domColor = st.color;
    let bestC = 0;
    for (const [col, cnt] of st.colors.entries()) {
      if (cnt > bestC) { bestC = cnt; domColor = col; }
    }
    const textOnly = st.entityCount > 0 && st.closedCount === 0 && st.openCount === 0 && st.textCount > 0;
    const source = getLayer(doc, name);
    const plotOff = source?.printable === false;
    const autoRole = plotOff ? 'ignore' : classifyLayerAutoRole(name, st.visible, domColor, textOnly, options);
    const override = options.layerRoles[name];
    const effectiveRole: AiLaserRole = override && override !== 'auto' ? override : autoRole;
    layerRoleMap.set(name, effectiveRole);
    // Paths on a layer whose name says nothing, with no choice made: same warning as Laser Clean (ailaser-ukendt-lag-01).
    // In .ai / SVG / PDF artwork the laser colours (red cut, blue score, green engrave) are the usual way to say it:
    // a layer with any line in a laser colour follows the colours (User Test R1: "Art" with red, blue and green lines).
    // A layer the .ai / PDF importer made keeps that note, also when the imported drawing is the open drawing.
    const artwork = options.artworkLayerNames === true || /^Imported /.test(source?.description ?? '');
    const laserColoured = artwork && [domColor, ...st.colors.keys()].some((c) => classifyColorRole(c) !== null);
    const unknown =
      (!override || override === 'auto') &&
      effectiveRole !== 'ignore' &&
      st.closedCount + st.openCount > 0 &&
      !isLaserLayerNameKnown(name, artwork) &&
      !laserColoured;
    layers.push({
      name,
      visible: st.visible,
      ...(plotOff ? { plotOff: true } : {}),
      color: domColor,
      entityCount: st.entityCount,
      closedCount: st.closedCount,
      openCount: st.openCount,
      textCount: st.textCount,
      autoRole,
      effectiveRole,
      ...(unknown ? { unknown: true } : {}),
    });
  }

  const resolveItemRole = (item: RawItem): AiLaserRole => {
    // Respect hidden/ignored nested inserts, explicit parent-layer overrides, hidden parent block inserts,
    // AND nested group overrides while preserving each child layer's own non-cut/ignore classification!
    if (item.hiddenByNestedInsert) return 'ignore';
    const parentOverride = item.parentLayer ? options.layerRoles[item.parentLayer] : undefined;
    if (item.parentExcluded) return 'ignore';
    const childOverride = options.layerRoles[item.sourceLayer];
    if (childOverride === 'ignore') return 'ignore';
    if (options.ignoreHiddenLayers && !item.childLayerVisible && (!childOverride || childOverride === 'auto')) {
      return 'ignore';
    }
    const childRole = layerRoleMap.get(item.sourceLayer) ?? 'cut';
    if (childRole === 'ignore') return 'ignore';
    if (childOverride && childOverride !== 'auto') return childOverride;
    // Innermost ancestor override (`nestedOverrideRole`) always takes precedence over outer `parentOverride`
    // (including explicit inner `'cut'` overriding outer `'engrave'`). When the effective ancestor role is
    // `'cut'`, preserve each child layer's own non-cut/ignore classification (`Engrave`, `Guides`); when it is
    // `'score'` or `'engrave'`, route default-cut children to that role!
    const effectiveAncestorRole =
      item.nestedOverrideRole ?? (parentOverride && parentOverride !== 'auto' ? parentOverride : undefined);
    if (effectiveAncestorRole && effectiveAncestorRole !== 'cut' && childRole === 'cut') {
      return effectiveAncestorRole;
    }
    return childRole;
  };

  progress(3);
  // 3. Apply optional Target Width Scaling BEFORE mm-based manufacturing ops (gap close, bridging, arc fitting, thin-web QA)
  // using exact analytic entity bounds over ALL CUT entities (closed AND unjoined open borders) so unjoined outlines
  // never explode on a small inner circle and curved targets hit exact physical mm size!
  let initialCutBBox: BBox | null = null;
  let initialActiveBBox: BBox | null = null;
  for (const item of rawItems) {
    if (item.isTextOrAnno) continue;
    const role = resolveItemRole(item);
    if (role === 'ignore') continue;
    const bb = entityExactBBox(item.entity, sampleTol);
    initialActiveBBox = unionBBox(initialActiveBBox, bb);
    if (role === 'cut') {
      initialCutBBox = unionBBox(initialCutBBox, bb);
    }
  }
  let scaleApplied = 1;
  const scaleRefBox = initialCutBBox ?? initialActiveBBox;
  const scaleTarget = scaleWidthMm ?? options.targetWidthMm;
  if (scaleTarget && scaleTarget > 0 && scaleRefBox && scaleRefBox.maxX - scaleRefBox.minX > 1e-3) {
    scaleApplied = scaleTarget / (scaleRefBox.maxX - scaleRefBox.minX);
    const scaleOrigin = { x: scaleRefBox.minX, y: scaleRefBox.minY };
    for (const item of rawItems) {
      if (!item.isTextOrAnno) {
        item.entity = scaleEntity(item.entity, scaleApplied, scaleOrigin);
      }
    }
  }

  // Partition into roles, build `before` preview & measure baseline issues (in final physical mm scale)
  const beforePreview: AiLaserPreviewPath[] = [];
  const beforeOpenEnds: Point2D[] = [];
  let beforeBBox: BBox | null = null;
  let verticesBefore = 0;
  let hiddenSkipped = 0;
  let ignoredCount = 0;

  let cutClosed: Array<{ entity: CadEntity; sourceLayer: string }> = [];
  let cutOpen: Array<{ entity: CadEntity; sourceLayer: string }> = [];
  let scoreItems: CadEntity[] = [];
  let engraveItems: CadEntity[] = [];

  for (const item of rawItems) {
    const role = resolveItemRole(item);
    if (!item.isTextOrAnno) {
      verticesBefore += countEntityVertices(item.entity);
      const sampled = sampleEntityPoints(item.entity, Math.max(0.08, sampleTol * 2));
      const bb = bboxOfPts(sampled.pts);
      beforeBBox = unionBBox(beforeBBox, bb);
      const d = entityToPreviewD(item.entity, Math.max(0.08, sampleTol * 2));
      if (d) beforePreview.push({ d, role });
    }

    if (role === 'ignore') {
      ignoredCount++;
      if (!item.layerVisible) hiddenSkipped++;
      continue;
    }
    if (item.isTextOrAnno) {
      if (options.ignoreTextAndAnnotations) {
        ignoredCount++;
      }
      continue;
    }

    if (role === 'score') {
      scoreItems.push(item.entity);
    } else if (role === 'engrave') {
      engraveItems.push(item.entity);
    } else {
      if (isEntityClosed(item.entity)) {
        cutClosed.push({ entity: item.entity, sourceLayer: item.sourceLayer });
      } else {
        cutOpen.push({ entity: item.entity, sourceLayer: item.sourceLayer });
        const ep = entityEndpoints(item.entity);
        if (ep) beforeOpenEnds.push(ep.start, ep.end);
      }
    }
  }

  const openCutsBefore = cutOpen.length;

  // Baseline topology check on cutClosed (before repairs) for accurate Before/After counters!
  const beforeLoops = buildLoopHierarchy(cutClosed, Math.max(0.05, sampleTol), Boolean(options.laserHeal));
  let selfIntersectionsBefore = 0;
  for (const item of cutClosed) {
    const s = sampleEntityPoints(item.entity, Math.max(0.05, sampleTol));
    if (s.closed && s.pts.length >= 3 && hasSelfIntersection(s.pts, true)) selfIntersectionsBefore++;
  }
  const floatingIslandsBefore = beforeLoops.filter((r) => r.depth >= 2 && r.depth % 2 === 0).length;
  const crossingPoints: Point2D[] = [];
  let crossingsBefore = 0;
  for (let i = 0; i < beforeLoops.length; i++) {
    for (let j = i + 1; j < beforeLoops.length; j++) {
      if (!bboxesOverlap(beforeLoops[i].bbox, beforeLoops[j].bbox)) continue;
      const hit = findFirstLoopCrossing(beforeLoops[i].pts, beforeLoops[j].pts, beforeLoops[i].bbox, beforeLoops[j].bbox);
      if (hit) {
        crossingsBefore++;
        if (crossingPoints.length < 120) crossingPoints.push(hit);
      }
    }
  }

  // Highlight floating islands in the Before preview
  for (const rec of beforeLoops) {
    if (rec.depth >= 2 && rec.depth % 2 === 0) {
      const d = entityToPreviewD(rec.entity, Math.max(0.08, sampleTol * 2));
      if (d) beforePreview.push({ d, role: 'cut', tag: 'island' });
    }
  }

  // Change tracking for the "Show changes" overlay — recorded once here, never recomputed while rendering.
  // Entities are tagged by object reference (ids may repeat across exploded block inserts).
  interface ChgTag {
    kind: AiLaserChangeKind;
    sub: AiLaserChangeSub;
    /** Emit one located item for this entity (false = highlight only, e.g. outlines rebuilt around a bridge). */
    item: boolean;
    at?: Point2D;
    bbox?: BBox;
  }
  const CHG_PRIO: Record<AiLaserChangeKind, number> = {
    smoothed: 0,
    closed: 1,
    relayered: 2,
    repaired: 3,
    bridge: 4,
    removed: 5,
    warning: 6,
  };
  const chgTags = new Map<CadEntity, ChgTag>();
  const smoothedEntities = new Set<CadEntity>();
  /** Smoothed outputs that are real simplifications of an over-detailed source path (Laser-Heal `smooth`). */
  const simplifiedEntities = new Set<CadEntity>();
  /** Ids of loops the engine made itself (stencil-bridged outlines): re-fitting them is not a source finding. */
  const engineMadeIds = new Set<string>();
  // Laser-Heal: per bridge loop, the straight-line parts it was built from (hole and islands), so the smooth rule
  // counts an over-detailed part once, whatever else is in its group and however many loops it became (council R4).
  const vertexKey = (p: Point2D) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
  const bridgeLoopSources = new Map<string, { parts: Set<string>[]; counted: Set<number> }>();
  let healSmoothedParts = 0;
  const changeList: AiLaserChange[] = [];
  const changeCounts: Record<AiLaserChangeKind, number> = {
    removed: 0,
    closed: 0,
    relayered: 0,
    repaired: 0,
    bridge: 0,
    smoothed: 0,
    warning: 0,
  };
  const changeStored = new Map<string, number>();
  const cappedChanges = new Set<string>();
  let removedPathsStored = 0;
  let removedDChars = 0;
  const previewTol = Math.max(0.08, sampleTol * 2);
  const pushChange = (c: Omit<AiLaserChange, 'd'>, removedEntities?: CadEntity | readonly CadEntity[]) => {
    changeCounts[c.kind]++;
    const key = `${c.kind}:${c.sub}`;
    const stored = changeStored.get(key) ?? 0;
    if (stored >= AI_LASER_MAX_CHANGES_PER_SUB) {
      cappedChanges.add(key);
      return;
    }
    changeStored.set(key, stored + 1);
    let d: string | undefined;
    const list = removedEntities === undefined ? [] : Array.isArray(removedEntities) ? removedEntities : [removedEntities as CadEntity];
    for (const removedEntity of list) {
      if (
        removedPathsStored >= AI_LASER_MAX_REMOVED_PATHS ||
        // Estimate first, so an outline that cannot fit is never serialised at all (no allocation spike on dense files).
        removedDChars + estimatePreviewDChars(removedEntity) > AI_LASER_MAX_REMOVED_D_CHARS
      ) {
        break;
      }
      // Hard limit inside the serialiser: it stops as soon as the outline would exceed the remaining budget.
      const remaining = AI_LASER_MAX_REMOVED_D_CHARS - removedDChars;
      const part = entityToPreviewD(removedEntity, previewTol, remaining);
      if (part) {
        // Several pieces of one drawn line form one spot with one outline.
        d = d ? `${d} ${part}` : part;
        removedDChars += part.length;
        removedPathsStored++;
      } else {
        // An outline that did not fit still uses up its estimated share, so repeated huge outlines stop early.
        removedDChars += Math.min(remaining, estimatePreviewDChars(removedEntity));
        break;
      }
    }
    changeList.push(d ? { ...c, d } : c);
  };
  const bboxCenter = (bb: BBox): Point2D => ({ x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 });
  const pointBox = (p: Point2D, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
  /** Past the per-reason cap only the exact count is kept — skip the (costly) bbox work entirely. */
  const countIfCapped = (kind: AiLaserChangeKind, sub: AiLaserChangeSub): boolean => {
    const key = `${kind}:${sub}`;
    if ((changeStored.get(key) ?? 0) < AI_LASER_MAX_CHANGES_PER_SUB) return false;
    changeCounts[kind]++;
    cappedChanges.add(key);
    return true;
  };
  /** Laser-Heal: ids of paths removed after joining (a gap the joiner closed on one of them went with it). */
  let removedAfterGaps: Set<string> | null = null;
  /** One removed spot: an entity, or the pieces of one drawn line (one spot, one zoom box around them all). */
  const pushRemoved = (what: CadEntity | readonly CadEntity[], sub: AiLaserChangeSub) => {
    const list = Array.isArray(what) ? what : [what as CadEntity];
    for (const e of list) removedAfterGaps?.add(e.id);
    if (countIfCapped('removed', sub)) return;
    let bb: BBox | null = null;
    for (const e of list) {
      const b = entityExactBBox(e, sampleTol);
      if (!b) continue;
      bb = bb ? { minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY), maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY) } : b;
    }
    if (!bb) {
      changeCounts.removed++;
      return;
    }
    pushChange({ kind: 'removed', sub, at: bboxCenter(bb), bbox: bb }, list);
  };
  /**
   * An entity with a located change is about to be replaced, removed or re-tagged by a later step:
   * emit its change now so a summary line never loses its spot (e.g. a merged contour that is then bridged).
   */
  const retireTag = (e: CadEntity, fallbackBox?: BBox | null) => {
    const prev = chgTags.get(e);
    if (!prev) return;
    chgTags.delete(e);
    if (!prev.item) return;
    if (countIfCapped(prev.kind, prev.sub)) return;
    const box = prev.bbox ?? fallbackBox ?? entityExactBBox(e, sampleTol);
    if (box) pushChange({ kind: prev.kind, sub: prev.sub, at: prev.at ?? bboxCenter(box), bbox: box });
    else changeCounts[prev.kind]++;
  };
  const tagChange = (e: CadEntity, t: ChgTag) => {
    const prev = chgTags.get(e);
    if (prev && CHG_PRIO[prev.kind] > CHG_PRIO[t.kind]) {
      // Keep the stronger highlight, but still count/locate the new change.
      if (t.item) {
        const box = t.bbox ?? entityExactBBox(e, sampleTol);
        if (box) pushChange({ kind: t.kind, sub: t.sub, at: t.at ?? bboxCenter(box), bbox: box });
        else changeCounts[t.kind]++;
      }
      return;
    }
    // A different change on the same entity: emit the earlier one first so its spot is kept. The same kind+sub
    // again (never happens today) intentionally keeps a single spot for the entity.
    if (prev && (prev.kind !== t.kind || prev.sub !== t.sub)) retireTag(e);
    chgTags.set(e, t);
  };
  /** Move tags across steps that rebuild an entity object (curve fitting, role styling). */
  const carryTag = (from: CadEntity, to: CadEntity) => {
    if (from === to) return;
    const t = chgTags.get(from);
    if (t) {
      chgTags.delete(from);
      chgTags.set(to, t);
    }
    if (smoothedEntities.has(from)) smoothedEntities.add(to);
    if (simplifiedEntities.has(from)) simplifiedEntities.add(to);
  };

  // 3b. Laser-Heal (F-002): dust — on the input geometry, before any joining.
  let dustRemoved = 0;
  const healDustMm = options.healDustMm ?? 0;
  const healMicroHoleMm = options.healMicroHoleMm ?? 0;
  const healThinSlitMm = options.healThinSlitMm ?? 0;
  if (healDustMm > 0) {
    // CUT and SCORE only: tiny ENGRAVE dots can be intended detail (e.g. a dotted fill).
    const dustIn: HealDustItem[] = [];
    const dustSrc: Array<{ list: 'closed' | 'open' | 'score'; idx: number }> = [];
    const addDust = (e: CadEntity, list: 'closed' | 'open' | 'score', idx: number) => {
      const closed = list === 'closed' || isEntityClosed(e);
      dustIn.push({ bbox: entityExactBBox(e, sampleTol), ends: closed ? null : entityEndpoints(e) });
      dustSrc.push({ list, idx });
    };
    // A tiny closed ring inside a part is a hole: the micro-hole rule's call, not dust (council R1/R2/R3). That is
    // decided below for every ring the same way, whatever the plate is drawn as (one entity, LINEs, doubled).
    cutClosed.forEach((it, i) => addDust(it.entity, 'closed', i));
    cutOpen.forEach((it, i) => addDust(it.entity, 'open', i));
    // SCORE paths form their own groups (a SCORE tick never keeps a CUT speck alive, and vice versa).
    let cutDust = findDustItems(dustIn, healDustMm, options.joinToleranceMm);
    // A tiny closed ring (one closed entity, or pieces such as two ARCs) lying inside other CUT geometry is a hole
    // in a part even when that part is not one closed entity yet (a plate drawn as four LINEs): it is the
    // micro-hole rule's call after joining, like a hole inside a closed plate (council R2).
    const rings = cutDust.length > 0 ? closedDustRings(dustIn, cutDust, options.joinToleranceMm) : [];
    if (rings.length > 0) {
      const dustEntity = (i: number): CadEntity => {
        const src = dustSrc[i];
        return src.list === 'closed' ? cutClosed[src.idx].entity : cutOpen[src.idx].entity;
      };
      const pathOf = (e: CadEntity): Point2D[] | null => {
        const sm = sampleEntityPoints(e, sampleTol);
        if (sm.pts.length < 2) return null;
        return sm.closed ? [...sm.pts, sm.pts[0]] : sm.pts;
      };
      const dustEnts = new Set<CadEntity>(cutDust.map(dustEntity));
      // Edges of the other CUT geometry, each wall once: a doubled outline must not cancel out in the parity test.
      const edges: Array<[Point2D, Point2D]> = [];
      const seenEdge = new Set<string>();
      const q = (v: number) => Math.round(v * 1000);
      for (const it of [...cutClosed, ...cutOpen]) {
        if (dustEnts.has(it.entity)) continue;
        const p = pathOf(it.entity);
        if (!p) continue;
        for (let k = 0; k + 1 < p.length; k++) {
          const a = `${q(p[k].x)},${q(p[k].y)}`;
          const b = `${q(p[k + 1].x)},${q(p[k + 1].y)}`;
          if (a === b) continue;
          const key = a < b ? `${a}|${b}` : `${b}|${a}`;
          if (seenEdge.has(key)) continue;
          seenEdge.add(key);
          edges.push([p[k], p[k + 1]]);
        }
      }
      const insidePart = createParityIndex(edges);
      const keep = new Set<number>();
      for (const ring of rings) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const i of ring) {
          const b = dustIn[i].bbox!;
          minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
          maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
        }
        const c = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
        // A real ring encloses its own centre (a doubled micro-stroke does not), and lies inside a part.
        const own = ring.map((i) => pathOf(dustEntity(i))).filter((p): p is Point2D[] => p !== null);
        if (insideByParity(c, own) && insidePart(c)) for (const i of ring) keep.add(i);
      }
      if (keep.size > 0) cutDust = cutDust.filter((i) => !keep.has(i));
    }
    const scoreStart = dustIn.length;
    scoreItems.forEach((e, i) => addDust(e, 'score', i));
    const scoreDust = findDustItems(dustIn.slice(scoreStart), healDustMm, options.joinToleranceMm).map((i) => i + scoreStart);
    const drop = { closed: new Set<number>(), open: new Set<number>(), score: new Set<number>() };
    for (const i of [...cutDust, ...scoreDust]) {
      const src = dustSrc[i];
      drop[src.list].add(src.idx);
      const e = src.list === 'closed' ? cutClosed[src.idx].entity : src.list === 'open' ? cutOpen[src.idx].entity : scoreItems[src.idx];
      pushRemoved(e, 'dust');
      dustRemoved++;
    }
    if (dustRemoved > 0) {
      cutClosed = cutClosed.filter((_, i) => !drop.closed.has(i));
      cutOpen = cutOpen.filter((_, i) => !drop.open.has(i));
      scoreItems = scoreItems.filter((_, i) => !drop.score.has(i));
    }
  }
  // Micro-holes and thin slits run after step 5 (joined, gap-closed and de-duplicated loops), so a hole or slit drawn
  // as separate LINE/ARC pieces (normal DXF) or with a micro-gap is treated like the same shape as one entity
  // (council R1).

  progress(4);
  // 4. Smart Open-Path Triage (Pre-Dedupe Open -> Join -> Auto-Close Micro-Gaps -> Route Internal Details)
  /** Slots this step makes on purpose from open strokes ("expand to slot"): never undone by the thin-slit rule. */
  const expandedSlots = new Set<CadEntity>();
  /**
   * What was removed as a double, by the drawn paths it came from (see {@link countDrawnDoubles}): the count is in
   * lines the user can find in the drawing, not in the pieces the joiner split them into (laser-heal-ux-01).
   */
  const dupRemovals: Array<{ roots: readonly string[]; bbox: BBox | null }> = [];
  let duplicatesRemoved = 0;
  /** Joined / split path id → the drawn paths it is made of (filled after joining). */
  const drawnPathsOf = new Map<string, readonly string[]>();
  const drawnPaths = (e: CadEntity): readonly string[] => drawnPathsOf.get(e.id) ?? [e.id];
  const drawnById = new Map<string, CadEntity>();
  const createDedupeFn = () => {
    interface DedupeEntry {
      pts: Point2D[];
      closed: boolean;
      bbox: BBox;
      perim: number;
    }
    const cellSize = 1.0;
    const dedupeTol = 0.05;
    const bbTol = 0.2;
    const grid = new Map<string, DedupeEntry[]>();
    return <T>(arr: T[], getEnt: (x: T) => CadEntity): T[] => {
      const res: T[] = [];
      for (const item of arr) {
        const sig = entityCanonicalSignature(getEnt(item), dedupeTol);
        if (sig) {
          const prefix = sig.closed ? 'L' : 'O';
          const gx = Math.floor(sig.bbox.minX / cellSize);
          const gy = Math.floor(sig.bbox.minY / cellSize);
          let isDup = false;
          for (let dx = -1; dx <= 1 && !isDup; dx++) {
            for (let dy = -1; dy <= 1 && !isDup; dy++) {
              const bucket = grid.get(`${prefix}:${gx + dx},${gy + dy}`);
              if (!bucket) continue;
              for (const prev of bucket) {
                if (
                  Math.abs(prev.bbox.minX - sig.bbox.minX) > bbTol ||
                  Math.abs(prev.bbox.maxX - sig.bbox.maxX) > bbTol ||
                  Math.abs(prev.bbox.minY - sig.bbox.minY) > bbTol ||
                  Math.abs(prev.bbox.maxY - sig.bbox.maxY) > bbTol
                ) {
                  continue;
                }
                const perimTol = Math.max(0.5, Math.max(prev.perim, sig.perim) * 0.05);
                if (Math.abs(prev.perim - sig.perim) > perimTol) continue;
                if (areCurvesGeometricallyEquivalent(prev.pts, prev.closed, sig.pts, sig.closed, dedupeTol)) {
                  isDup = true;
                  break;
                }
              }
            }
          }
          if (isDup) {
            dupRemovals.push({ roots: drawnPaths(getEnt(item)), bbox: entityExactBBox(getEnt(item), sampleTol) });
            retireTag(getEnt(item));
            pushRemoved(getEnt(item), 'duplicate');
            continue;
          }
          const cellKey = `${prefix}:${gx},${gy}`;
          const existing = grid.get(cellKey);
          if (existing) existing.push(sig);
          else grid.set(cellKey, [sig]);
        }
        res.push(item);
      }
      return res;
    };
  };

  let joinedSegments = 0;
  const curvedSourceIds = new Set<string>();
  let joinedSegKinds = new Map<string, JoinSegKind[]>();
  // Laser-Heal may narrow the join distance (its gap rule off = ends in contact only); Core uses joinToleranceMm.
  const joinTol = options.joinGapMm ?? options.joinToleranceMm;
  // Laser-Heal only: gaps between the free ends of different paths that the joiner can close (≤ join distance),
  // measured before joining. A gap counts as closed only when ONE joined path is built from the paths on both sides
  // and has no open end left at the gap, and that path is not removed later (provenance, not position: council R5).
  const gapPaths: Array<{ id: string; start: Point2D; end: Point2D }> = [];
  if (options.laserHeal && cutOpen.length > 1) {
    for (const c of cutOpen) {
      const ep = entityEndpoints(c.entity);
      if (ep) gapPaths.push({ id: c.entity.id, start: ep.start, end: ep.end });
    }
  }
  const healEndGaps: HealEndGap[] = gapPaths.length > 1 ? findEndGaps(gapPaths, LASER_JOIN_CONTACT_MM, joinTol) : [];
  const healGapsJoined: Array<{ gap: HealEndGap; outId: string }> = [];
  if (healEndGaps.length > 0) removedAfterGaps = new Set();
  // "Close gaps" between loose pieces of an outline (LINE/ARC from another CAD program): a gap up to the value
  // between the ends of DIFFERENT paths is bridged with a short straight piece before joining, when that closes a
  // contour (see `findOutlineGapBridges`). The joiner then builds the closed contour itself, so duplicates on the
  // edge are recognised against it. The gap between the two ends of one path is closed further below as before.
  // The drawn paths before joining, for counting removed doubles as lines the user can find.
  for (const c of cutOpen) drawnById.set(c.entity.id, c.entity);
  const outlineBridges = addOutlineGapBridges(cutOpen, joinTol, options.closeMicroGapMm, curveSampleTol);
  if (outlineBridges.length > 0) {
    removedAfterGaps ??= new Set();
    for (const b of outlineBridges) cutOpen.push(b.item);
  }
  const outlineGapsJoined: Array<{ gap: OutlineGapBridge; outId: string }> = [];
  if (cutOpen.length > 1 && joinTol > 0) {
    let jRes = joinOpenEntities(cutOpen, joinTol, curveSampleTol, options.closeMicroGapMm, options.joinToleranceMm);
    if (outlineBridges.length > 0) {
      // A bridge counts (and stays) only when it ended in a closed contour; otherwise join again without it, so an
      // open outline keeps its real gap and is reported instead of getting a stray piece.
      const closedSources = new Map<string, string>();
      for (const j of jRes.joined) {
        if (!isEntityClosed(j.entity)) continue;
        for (const id of jRes.joinedOutSources.get(j.entity.id) ?? []) closedSources.set(id, j.entity.id);
      }
      const unused = new Set(outlineBridges.filter((b) => !closedSources.has(b.item.entity.id)).map((b) => b.item.entity.id));
      if (unused.size > 0) {
        cutOpen = cutOpen.filter((c) => !unused.has(c.entity.id));
        jRes = joinOpenEntities(cutOpen, joinTol, curveSampleTol, options.closeMicroGapMm, options.joinToleranceMm);
        closedSources.clear();
        for (const j of jRes.joined) {
          if (!isEntityClosed(j.entity)) continue;
          for (const id of jRes.joinedOutSources.get(j.entity.id) ?? []) closedSources.set(id, j.entity.id);
        }
      }
      for (const b of outlineBridges) {
        const outId = closedSources.get(b.item.entity.id);
        if (outId) outlineGapsJoined.push({ gap: b.gap, outId });
      }
    }
    // The bridge pieces are not drawn segments: they do not count as joined segments.
    joinedSegments = Math.max(0, jRes.joinedCount - outlineGapsJoined.length);
    for (const id of jRes.curvedSourceIds) curvedSourceIds.add(id);
    joinedSegKinds = jRes.joinedSegKinds;
    // A removed double counts in drawn paths whether or not the gap rule joined its copies first (council R5), and a
    // piece split off a drawn line counts as that line.
    for (const [id, src] of jRes.pieceSource) if (id !== src) drawnPathsOf.set(id, [src]);
    for (const [id, src] of jRes.joinedOutSources) drawnPathsOf.set(id, [...src]);
    if (healEndGaps.length > 0) {
      const outsBySource = new Map<string, CadEntity[]>();
      for (const j of jRes.joined) {
        const src = jRes.joinedOutSources.get(j.entity.id);
        if (!src || src.size < 2) continue;
        for (const id of src) {
          const list = outsBySource.get(id);
          if (list) list.push(j.entity);
          else outsBySource.set(id, [j.entity]);
        }
      }
      const usedEnds = new Set<number>();
      for (const g of healEndGaps) {
        if (usedEnds.has(g.ka) || usedEnds.has(g.kb)) continue;
        const bIds = g.b.map((o) => gapPaths[o].id);
        const out = g.a
          .flatMap((o) => outsBySource.get(gapPaths[o].id) ?? [])
          .find((e) => {
            const src = jRes.joinedOutSources.get(e.id)!;
            if (!bIds.some((id) => src.has(id))) return false;
            if (isEntityClosed(e)) return true;
            const ep = entityEndpoints(e);
            const reach = g.d / 2 + LASER_JOIN_CONTACT_MM;
            return !ep || (dist(ep.start, g.mid) > reach && dist(ep.end, g.mid) > reach);
          });
        if (!out) continue;
        usedEnds.add(g.ka);
        usedEnds.add(g.kb);
        healGapsJoined.push({ gap: g, outId: out.id });
      }
    }
    const stillOpen: Array<{ entity: CadEntity; sourceLayer: string }> = [];
    if (joinedSegments > 0) {
      // Only outputs that really join 2+ originals (same attribution as `joinedCount`): snapped double-cut copies,
      // standalone near-closed paths and re-assembled fragments of ONE original line are not join spots.
      // Input endpoints = where separate pieces met. A joined output's first vertex that sits on one of them (and is not
      // a free end of an open chain) is a real junction — the spot and a local zoom box go there.
      const jTol = Math.max(joinTol, 1e-4);
      const cell = jTol * 2;
      const endGrid = new Map<string, Point2D[]>();
      const cellKey = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
      for (const c of cutOpen) {
        const ep = entityEndpoints(c.entity);
        if (!ep) continue;
        for (const p of [ep.start, ep.end]) {
          const k = cellKey(p.x, p.y);
          const list = endGrid.get(k);
          if (list) list.push(p);
          else endGrid.set(k, [p]);
        }
      }
      // Number of input endpoints at `v` (stops at 2). Two = two pieces really met there; a single one can be a
      // T-stem touching the outline of a neighbouring room (council R5), so it is only a fallback.
      const inputEndsAt = (v: Point2D): number => {
        const cx = Math.floor(v.x / cell);
        const cy = Math.floor(v.y / cell);
        let n = 0;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const list = endGrid.get(`${cx + dx},${cy + dy}`);
            if (!list) continue;
            for (const p of list) if (dist(p, v) <= jTol && ++n >= 2) return n;
          }
        }
        return n;
      };
      for (const item of jRes.joined) {
        if (!jRes.joinedOutIds.has(item.entity.id)) continue;
        const e = item.entity;
        let at: Point2D | undefined;
        let bbox: BBox | undefined;
        if (e.type === 'polyline' && e.vertices.length > 0) {
          const v = e.vertices;
          const from = e.closed ? 0 : 1;
          const to = e.closed ? v.length - 1 : v.length - 2;
          let single = -1;
          for (let i = from; i <= to && !at; i++) {
            const n = inputEndsAt(v[i]);
            if (n >= 2) at = { x: v[i].x, y: v[i].y };
            else if (n === 1 && single < 0) single = i;
          }
          if (!at && single >= 0) at = { x: v[single].x, y: v[single].y };
          if (!at && e.closed) at = { x: v[0].x, y: v[0].y };
          if (at) {
            // Size from the vertex bounds (no exact bbox work just for the zoom box).
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const p of v) {
              if (p.x < x0) x0 = p.x;
              if (p.x > x1) x1 = p.x;
              if (p.y < y0) y0 = p.y;
              if (p.y > y1) y1 = p.y;
            }
            bbox = pointBox(at, Math.max(2, Math.max(x1 - x0, y1 - y0) * 0.15));
          }
        }
        tagChange(e, { kind: 'closed', sub: 'join', item: true, at, bbox });
      }
    }
    for (const item of jRes.joined) {
      if (isEntityClosed(item.entity)) cutClosed.push(item);
      else stillOpen.push(item);
    }
    cutOpen = stillOpen;
  }

  // After joining closed loops (preserving shared edges between adjacent boxes!), drop any leftover open
  // duplicate edge that lies 100% collinearly on the boundary of existing closed CUT contours OR on a
  // strictly longer open chain (exact 1D interval coverage so diagonals touching corners are NEVER dropped!).
  if (options.removeDuplicates && cutOpen.length > 0) {
    // Sample curves at <= 0.01 mm chordal sagitta so arc/circle discretizations stay strictly within the 0.05 mm
    // coverage tolerance across practical radii (up to R = 2000+ mm) regardless of `curveToleranceMm`!
    const covSampleTol = Math.min(0.01, sampleTol);
    const sampleWithSegKinds = (
      entity: CadEntity,
      isClosed: boolean,
    ): { pts: Point2D[]; segKinds: JoinSegKind[] } => {
      if (entity.type === 'polyline') {
        const v = entity.vertices;
        const rawKinds = joinedSegKinds.get(entity.id);
        const pts: Point2D[] = [];
        const segKinds: JoinSegKind[] = [];
        const edgeCount = isClosed ? v.length : Math.max(0, v.length - 1);
        for (let i = 0; i < edgeCount; i++) {
          const a = v[i];
          const b = v[(i + 1) % v.length];
          if (a.bulge && Math.abs(a.bulge) > 1e-6) {
            const arcPts = bulgeArcPoints(a, b, a.bulge, covSampleTol);
            for (let k = 0; k < arcPts.length - 1; k++) {
              pts.push(arcPts[k]);
              segKinds.push('exact-curve');
            }
          } else {
            pts.push({ x: a.x, y: a.y });
            segKinds.push(rawKinds?.[i] ?? 'straight');
          }
        }
        if (!isClosed && v.length > 0) pts.push({ x: v[v.length - 1].x, y: v[v.length - 1].y });
        return { pts, segKinds };
      }
      const s = sampleEntityPoints(entity, covSampleTol);
      const kind: JoinSegKind =
        entity.type === 'spline'
          ? 'spline'
          : entity.type === 'circle' || entity.type === 'arc' || entity.type === 'ellipse'
            ? 'exact-curve'
            : 'straight';
      const segCount = isClosed ? s.pts.length : Math.max(0, s.pts.length - 1);
      return { pts: s.pts, segKinds: new Array(segCount).fill(kind) };
    };
    const boundaryPaths: Array<{
      pts: Point2D[];
      segKinds: JoinSegKind[];
      closed: boolean;
      bbox: BBox | null;
      bbDiag: number;
      ownerOpenIdx: number;
      len: number;
    }> = [];
    for (const c of cutClosed) {
      const { pts, segKinds } = sampleWithSegKinds(c.entity, true);
      const bb = bboxOfPts(pts);
      const bbDiag = bb ? Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY) : 0;
      boundaryPaths.push({ pts, segKinds, closed: true, bbox: bb, bbDiag, ownerOpenIdx: -1, len: Infinity });
    }
    const openSampled = cutOpen.map((o, idx) => {
      const { pts, segKinds } = sampleWithSegKinds(o.entity, false);
      const len = polylinePerimeter(pts, false);
      const bb = bboxOfPts(pts);
      const bbDiag = bb ? Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY) : 0;
      boundaryPaths.push({ pts, segKinds, closed: false, bbox: bb, bbDiag, ownerOpenIdx: idx, len });
      return { pts, segKinds, len, bbox: bb, bbDiag };
    });
    const droppedOpen = new Uint8Array(cutOpen.length);
    const removedPieces = new Map<string, CadEntity[]>();
    const isSegCovered = (
      p: Point2D,
      q: Point2D,
      selfOpenIdx: number,
      selfLen: number,
      segKind: JoinSegKind,
      selfBbDiag: number,
    ): boolean => {
      const segLen = Math.hypot(q.x - p.x, q.y - p.y);
      const maxTol = segKind === 'straight' ? 0.05 : 0.1;
      const minX = Math.min(p.x, q.x) - maxTol;
      const maxX = Math.max(p.x, q.x) + maxTol;
      const minY = Math.min(p.y, q.y) - maxTol;
      const maxY = Math.max(p.y, q.y) + maxTol;
      // Exact per-segment Bezier circle-approximation allowance (up to 0.10 mm) ONLY when one side
      // is a true spline segment and the other is curved — keeping exact native Arc/Circle/Ellipse
      // segments and straight-edged polygon segments strictly at 0.05 mm!
      const tolForHostSeg = (bp: typeof boundaryPaths[number], hostKind: JoinSegKind): number => {
        const allowBez =
          (segKind === 'spline' && hostKind !== 'straight') ||
          (segKind === 'exact-curve' && hostKind === 'spline');
        return allowBez
          ? Math.max(0.05, Math.min(0.1, Math.max(selfBbDiag, bp.bbDiag) * 0.00025))
          : 0.05;
      };
      const eligible = (bp: typeof boundaryPaths[number]): boolean => {
        if (!bp.bbox || bp.bbox.maxX < minX || bp.bbox.minX > maxX || bp.bbox.maxY < minY || bp.bbox.minY > maxY) return false;
        if (bp.ownerOpenIdx === selfOpenIdx) return false;
        if (bp.ownerOpenIdx >= 0) {
          if (droppedOpen[bp.ownerOpenIdx]) return false;
          // Strict total order (NO fuzzy tie band!): strictly longer open path (or earlier index on exact tie) wins!
          if (bp.len < selfLen || (bp.len === selfLen && bp.ownerOpenIdx > selfOpenIdx)) {
            return false;
          }
        }
        return true;
      };
      if (segLen <= 1e-5) {
        for (const bp of boundaryPaths) {
          if (!eligible(bp)) continue;
          const n = bp.pts.length;
          const segCount = bp.closed ? n : n - 1;
          for (let k = 0; k < segCount; k++) {
            const tol = tolForHostSeg(bp, bp.segKinds[k] ?? 'straight');
            if (pointToSegDist(p, bp.pts[k], bp.pts[(k + 1) % n]).d <= tol) return true;
          }
        }
        return false;
      }
      const ux = (q.x - p.x) / segLen;
      const uy = (q.y - p.y) / segLen;
      const intervals: Array<[number, number]> = [];
      for (const bp of boundaryPaths) {
        if (!eligible(bp)) continue;
        const n = bp.pts.length;
        const segCount = bp.closed ? n : n - 1;
        for (let k = 0; k < segCount; k++) {
          const tol = tolForHostSeg(bp, bp.segKinds[k] ?? 'straight');
          const e1 = bp.pts[k];
          const e2 = bp.pts[(k + 1) % n];
          const d1x = e1.x - p.x;
          const d1y = e1.y - p.y;
          const d2x = e2.x - p.x;
          const d2y = e2.y - p.y;
          const s1 = d1x * ux + d1y * uy;
          const perp1 = -d1x * uy + d1y * ux;
          const s2 = d2x * ux + d2y * uy;
          const perp2 = -d2x * uy + d2y * ux;
          if ((perp1 > tol && perp2 > tol) || (perp1 < -tol && perp2 < -tol)) continue;
          let tMin = 0;
          let tMax = 1;
          const dPerp = perp2 - perp1;
          if (Math.abs(dPerp) > 1e-12) {
            let ta = (-tol - perp1) / dPerp;
            let tb = (tol - perp1) / dPerp;
            if (ta > tb) {
              const tmp = ta;
              ta = tb;
              tb = tmp;
            }
            tMin = Math.max(tMin, ta);
            tMax = Math.min(tMax, tb);
            if (tMin > tMax + 1e-12) continue;
          }
          const sA = s1 + (s2 - s1) * tMin;
          const sB = s1 + (s2 - s1) * tMax;
          const lo = Math.max(0, Math.min(sA, sB) - tol);
          const hi = Math.min(segLen, Math.max(sA, sB) + tol);
          if (hi > lo) intervals.push([lo, hi]);
        }
      }
      if (intervals.length === 0) return false;
      intervals.sort((a, b) => a[0] - b[0]);
      let covered = 0;
      for (const [lo, hi] of intervals) {
        if (lo > covered + 1e-3) return false;
        if (hi > covered) covered = hi;
        if (covered >= segLen - 1e-3) return true;
      }
      return covered >= segLen - 1e-3;
    };
    // Process shortest-first (and later-index-first on exact tie) so a dropped path NEVER covers a survivor!
    const evalOrder = Array.from({ length: cutOpen.length }, (_, idx) => idx).sort(
      (a, b) => openSampled[a].len - openSampled[b].len || b - a,
    );
    for (const oi of evalOrder) {
      const { pts, segKinds, len, bbDiag } = openSampled[oi];
      if (pts.length >= 2) {
        let allCovered = true;
        for (let k = 0; k < pts.length - 1; k++) {
          if (!isSegCovered(pts[k], pts[k + 1], oi, len, segKinds[k] ?? 'straight', bbDiag)) {
            allCovered = false;
            break;
          }
        }
        if (allCovered) {
          droppedOpen[oi] = 1;
          const roots = drawnPaths(cutOpen[oi].entity);
          dupRemovals.push({ roots, bbox: entityExactBBox(cutOpen[oi].entity, sampleTol) });
          retireTag(cutOpen[oi].entity);
          // One spot per drawn line: the pieces of one doubled line are shown (and zoomed to) together.
          const key = [...roots].sort().join('|');
          const group = removedPieces.get(key);
          if (group) group.push(cutOpen[oi].entity);
          else removedPieces.set(key, [cutOpen[oi].entity]);
        }
      }
    }
    for (const pieces of removedPieces.values()) pushRemoved(pieces, 'duplicate');
    cutOpen = cutOpen.filter((_, oi) => !droppedOpen[oi]);
  }

  // Auto-close micro-gaps on near-closed open paths (rejecting zero-area back-and-forth hairpins!)
  let microGapsClosed = 0;
  if (options.closeMicroGapMm > 0 && cutOpen.length > 0) {
    const stillOpen: Array<{ entity: CadEntity; sourceLayer: string }> = [];
    for (const item of cutOpen) {
      const ep = entityEndpoints(item.entity);
      const gap = ep ? dist(ep.start, ep.end) : Infinity;
      const sampled = sampleEntityPoints(item.entity, curveSampleTol);
      const perim = polylinePerimeter(sampled.pts, false);
      const enclosedArea = sampled.pts.length >= 3 ? Math.abs(polygonSignedArea(sampled.pts)) : 0;
      const isSelfX = sampled.pts.length >= 4 && hasSelfIntersection(sampled.pts, true);
      // Only auto-close if the gap is tiny compared to perimeter AND encloses real area (or self-intersecting bowtie)!
      if (
        gap <= options.closeMicroGapMm &&
        perim > Math.max(gap * 3, 1.0) &&
        sampled.pts.length >= 3 &&
        (enclosedArea > 1e-3 || isSelfX)
      ) {
        microGapsClosed++;
        const closedFrom = cutClosed.length;
        const gapAt = ep ? { x: (ep.start.x + ep.end.x) / 2, y: (ep.start.y + ep.end.y) / 2 } : undefined;
        const gapBox = ep && gapAt ? pointBox(gapAt, Math.max(gap, 0.25) * 2) : undefined;
        const e = item.entity;
        retireTag(e);
        if (e.type === 'polyline') {
          const verts = e.vertices.slice();
          if (verts.length > 3 && dist(verts[0], verts[verts.length - 1]) <= 0.05) verts.pop();
          cutClosed.push({ entity: { ...e, vertices: verts, closed: true }, sourceLayer: item.sourceLayer });
        } else if (e.type === 'spline') {
          // For CV NURBS splines with explicit knot vector: verify actual clamping before snapping terminal CVs;
          // if unclamped, emit a physically closed polyline from the evaluated curve points instead!
          const deg = e.degree ?? 3;
          const nPts = e.points.length;
          if (e.mode === 'cv' && nPts >= 2 && e.knots && e.knots.length >= nPts + deg + 1) {
            const k = e.knots;
            const isClamped =
              Math.abs(k[0] - k[deg]) < 1e-9 && Math.abs(k[nPts] - k[nPts + deg]) < 1e-9;
            if (isClamped) {
              const pts = e.points.map((p) => ({ x: p.x, y: p.y }));
              pts[pts.length - 1] = { x: pts[0].x, y: pts[0].y };
              cutClosed.push({ entity: { ...e, points: pts, closed: true }, sourceLayer: item.sourceLayer });
            } else {
              const pl: PolylineEntity = {
                id: e.id,
                type: 'polyline',
                layer: e.layer,
                color: e.color,
                colorAci: e.colorAci,
                linetype: e.linetype,
                lineweight: e.lineweight,
                ltscale: e.ltscale,
                visible: true,
                vertices: sampled.pts.map((p) => ({ x: p.x, y: p.y })),
                closed: true,
              };
              curvedSourceIds.add(pl.id);
              cutClosed.push({ entity: pl, sourceLayer: item.sourceLayer });
            }
          } else {
            cutClosed.push({ entity: { ...e, closed: true }, sourceLayer: item.sourceLayer });
          }
        } else {
          const pl: PolylineEntity = {
            id: createId(),
            type: 'polyline',
            layer: e.layer,
            color: e.color,
            colorAci: e.colorAci,
            linetype: e.linetype,
            lineweight: e.lineweight,
            ltscale: e.ltscale,
            visible: true,
            vertices: sampled.pts.map((p) => ({ x: p.x, y: p.y })),
            closed: true,
          };
          if (e.type === 'arc' || e.type === 'ellipse') curvedSourceIds.add(pl.id);
          cutClosed.push({ entity: pl, sourceLayer: item.sourceLayer });
        }
        for (let k = closedFrom; k < cutClosed.length; k++) {
          tagChange(cutClosed[k].entity, { kind: 'closed', sub: 'gap', item: k === closedFrom, at: gapAt, bbox: gapBox });
        }
      } else {
        stillOpen.push(item);
      }
    }
    cutOpen = stillOpen;
  }

  // Route remaining open paths based on whether they sit INSIDE a closed cut silhouette
  let openInsideRoutedToScore = 0;
  let openOutsideRoutedToScore = 0;
  let openInsideRoutedToEngrave = 0;
  let openOutsideRoutedToEngrave = 0;
  let openExpandedToSlots = 0;
  let openIgnored = 0;
  if (cutOpen.length > 0) {
    const closedSampled = cutClosed.map((c) => {
      const s = sampleEntityPoints(c.entity, Math.max(0.08, sampleTol * 2));
      return { pts: s.pts, bbox: bboxOfPts(s.pts) };
    });
    const remainingOpenCut: Array<{ entity: CadEntity; sourceLayer: string }> = [];

    // Interpolate true arc-length position at `frac` in [0, 1] and use 2-of-3 majority across {0.25, 0.5, 0.75}
    // so symmetric V-creases whose apex touches ANY polygon edge (top/right/bottom/left) are classified identically
    // while external V-lines touching a boundary remain strictly OUTSIDE!
    const arcPointAt = (pts: readonly Point2D[], frac: number): Point2D | null => {
      if (pts.length === 0) return null;
      if (pts.length === 1) return pts[0];
      let total = 0;
      for (let k = 0; k < pts.length - 1; k++) total += dist(pts[k], pts[k + 1]);
      if (total < 1e-9) return pts[0];
      const target = total * frac;
      let acc = 0;
      for (let k = 0; k < pts.length - 1; k++) {
        const seg = dist(pts[k], pts[k + 1]);
        if (acc + seg >= target && seg > 1e-9) {
          const t = (target - acc) / seg;
          return { x: pts[k].x + (pts[k + 1].x - pts[k].x) * t, y: pts[k].y + (pts[k + 1].y - pts[k].y) * t };
        }
        acc += seg;
      }
      return pts[pts.length - 1];
    };

    // Open paths that still form the broken edge of a part (ends that nearly meet, gaps above "Close gaps") stay open
    // CUT outside other contours: moving the plate edge to SCORE would only mark the sheet while the result looked
    // ready. Kept on CUT they get the open-contour warning and the result is not laser-ready.
    const brokenOutline = new Set<number>();
    if (options.openOutsideAction === 'score') {
      const reach = Math.max(1, 4 * options.closeMicroGapMm, 4 * joinTol);
      const byLayer = new Map<string, number[]>();
      cutOpen.forEach((c, i) => {
        if (!entityEndpoints(c.entity)) return;
        const l = byLayer.get(c.sourceLayer);
        if (l) l.push(i);
        else byLayer.set(c.sourceLayer, [i]);
      });
      for (const idxs of byLayer.values()) {
        const paths = idxs.map((i) => {
          const ep = entityEndpoints(cutOpen[i].entity)!;
          return { start: ep.start, end: ep.end, pts: sampleEntityPoints(cutOpen[i].entity, Math.max(0.08, sampleTol * 2)).pts };
        });
        for (const o of brokenOutlinePaths(paths, Math.max(joinTol, 1e-4), reach)) brokenOutline.add(idxs[o]);
      }
    }
    for (let oi = 0; oi < cutOpen.length; oi++) {
      const item = cutOpen[oi];
      const s = sampleEntityPoints(item.entity, Math.max(0.08, sampleTol * 2));
      const p25 = arcPointAt(s.pts, 0.25);
      const p50 = arcPointAt(s.pts, 0.5);
      const p75 = arcPointAt(s.pts, 0.75);
      const samplePts = [p25, p50, p75].filter((p): p is Point2D => p !== null);
      const isInside =
        samplePts.length > 0 &&
        closedSampled.some((cl) => {
          if (!cl.bbox) return false;
          let hits = 0;
          for (const pt of samplePts) {
            if (
              pt.x >= cl.bbox.minX &&
              pt.x <= cl.bbox.maxX &&
              pt.y >= cl.bbox.minY &&
              pt.y <= cl.bbox.maxY &&
              pointInPolygon(pt, cl.pts)
            ) {
              hits++;
              if (hits >= 2) return true;
            }
          }
          return false;
        });

      let action = isInside ? options.openInsideAction : options.openOutsideAction;
      if (!isInside && brokenOutline.has(oi) && action === 'score') action = 'keep-cut';
      if (action === 'score') {
        scoreItems.push(item.entity);
        tagChange(item.entity, { kind: 'relayered', sub: isInside ? 'open-in-score' : 'open-out-score', item: true });
        if (isInside) openInsideRoutedToScore++;
        else openOutsideRoutedToScore++;
      } else if (action === 'engrave') {
        engraveItems.push(item.entity);
        tagChange(item.entity, { kind: 'relayered', sub: isInside ? 'open-in-engrave' : 'open-out-engrave', item: true });
        if (isInside) openInsideRoutedToEngrave++;
        else openOutsideRoutedToEngrave++;
      } else if (action === 'expand-slot') {
        const w = item.entity.lineweight >= 0.4 ? item.entity.lineweight : options.expandSlotWidthMm;
        const slot = expandOpenStrokeToSlot(item.entity, w, curveSampleTol);
        retireTag(item.entity);
        if (slot) {
          curvedSourceIds.add(slot.id);
          expandedSlots.add(slot);
          cutClosed.push({ entity: slot, sourceLayer: item.sourceLayer });
          tagChange(slot, { kind: 'repaired', sub: 'slot', item: true });
          openExpandedToSlots++;
        }
      } else if (action === 'ignore') {
        ignoredCount++;
        openIgnored++;
        retireTag(item.entity);
        pushRemoved(item.entity, 'ignored');
      } else {
        remainingOpenCut.push(item);
      }
    }
    cutOpen = remainingOpenCut;
  }
  const openRoutedToScore = openInsideRoutedToScore + openOutsideRoutedToScore;
  const openRoutedToEngrave = openInsideRoutedToEngrave + openOutsideRoutedToEngrave;

  progress(5);
  // 5. Duplicate Elimination (Double-Cut Prevention via boundary-safe 2D spatial grid + exact verification)
  if (options.removeDuplicates) {
    for (const list of [cutClosed.map((x) => x.entity), cutOpen.map((x) => x.entity), scoreItems, engraveItems]) {
      for (const e of list) if (!drawnPathsOf.has(e.id) && !drawnById.has(e.id)) drawnById.set(e.id, e);
    }
    const dedupeList = createDedupeFn();
    cutClosed = dedupeList(cutClosed, (x) => x.entity);
    cutOpen = dedupeList(cutOpen, (x) => x.entity);
    scoreItems = dedupeList(scoreItems, (x) => x);
    engraveItems = dedupeList(engraveItems, (x) => x);
  }
  if (dupRemovals.length > 0) {
    const kept = new Set<string>();
    for (const list of [cutClosed.map((x) => x.entity), cutOpen.map((x) => x.entity), scoreItems, engraveItems]) {
      for (const e of list) for (const id of drawnPaths(e)) kept.add(id);
    }
    duplicatesRemoved = countDrawnDoubles(dupRemovals, kept, drawnById, sampleTol);
  }

  // 5b. Laser-Heal (F-002): micro-holes and thin slits on the final closed CUT loops (incl. loops joined from pieces
  // or closed over a micro-gap in step 4, after de-duplication so a doubled slit counts once).
  let microHolesRemoved = 0;
  let slitsToScore = 0;
  const dropHealTag = (e: CadEntity) => {
    // A loop closed/joined in step 4 that this rule removes or replaces: its "closed" highlight would point at
    // geometry that is no longer there.
    chgTags.delete(e);
  };
  if (healMicroHoleMm > 0 && cutClosed.length >= 1) {
    // Holes = odd depth in the CUT hierarchy. A removed hole takes everything inside it along (it would fall out).
    // A loose closed speck smaller than the limit (depth 0, e.g. when only part of a drawing is selected) cannot be
    // cut either and goes too — the same geometry is treated the same with or without its outline (UX test R1).
    const recs = buildLoopHierarchy(
      cutClosed.filter((c) => !expandedSlots.has(c.entity)),
      Math.max(0.05, sampleTol),
      Boolean(options.laserHeal),
    );
    const removedIdx = new Set<number>();
    const order = recs.map((_, i) => i).sort((a, b) => recs[a].depth - recs[b].depth || a - b);
    for (const i of order) {
      const r = recs[i];
      const parentGone = r.parentIdx >= 0 && removedIdx.has(r.parentIdx);
      const tinyHole = Math.max(r.bbox.maxX - r.bbox.minX, r.bbox.maxY - r.bbox.minY) < healMicroHoleMm;
      if (parentGone || tinyHole) removedIdx.add(i);
    }
    if (removedIdx.size > 0) {
      const gone = new Set<CadEntity>();
      for (const i of [...removedIdx].sort((a, b) => a - b)) {
        gone.add(recs[i].entity);
        dropHealTag(recs[i].entity);
        pushRemoved(recs[i].entity, 'micro-hole');
        microHolesRemoved++;
      }
      cutClosed = cutClosed.filter((c) => !gone.has(c.entity));
    }
  }
  // Cut Only keeps closed cuts. Explicit SCORE assignments were routed before this automatic conversion.
  if (options.preset !== 'cut-only' && healThinSlitMm > 0 && cutClosed.length > 0) {
    const kept: Array<{ entity: CadEntity; sourceLayer: string }> = [];
    for (const item of cutClosed) {
      if (expandedSlots.has(item.entity)) {
        kept.push(item);
        continue;
      }
      const s = sampleEntityPoints(item.entity, curveSampleTol);
      const slit = s.closed && !s.truncated && s.pts.length >= 3 ? detectStraightSlit(s.pts, healThinSlitMm, curveSampleTol) : null;
      if (!slit) {
        kept.push(item);
        continue;
      }
      const line: LineEntity = {
        id: createId(),
        type: 'line',
        layer: item.entity.layer,
        color: item.entity.color,
        colorAci: item.entity.colorAci,
        linetype: 'CONTINUOUS',
        lineweight: item.entity.lineweight,
        ltscale: 1,
        visible: true,
        p1: slit.a,
        p2: slit.b,
      };
      dropHealTag(item.entity);
      tagChange(line, { kind: 'relayered', sub: 'slit', item: true, bbox: bboxOfPts(s.pts) ?? undefined });
      scoreItems.push(line);
      slitsToScore++;
    }
    cutClosed = kept;
  }

  // Distinguish curved source geometry (exact provenance — zero vertex-count heuristics!)
  // from purely straight-edged polygons so genuine small polygon faces are NEVER deleted.
  const entityHasCurvedSource = (e: CadEntity): boolean => {
    if (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse' || e.type === 'spline') return true;
    if (curvedSourceIds.has(e.id)) return true;
    if (e.type === 'polyline' && e.vertices.some((v) => Boolean(v.bulge && Math.abs(v.bulge) > 1e-6))) return true;
    return false;
  };
  const isValidBooleanLoop = (loop: readonly Point2D[], hasCurvedSource: boolean): boolean => {
    if (loop.length < 3) return false;
    const area = Math.abs(polygonSignedArea(loop));
    if (area < 1e-6) return false;
    if (hasCurvedSource) {
      if (area < 1e-3) return false;
      if (area < 0.02) {
        const perim = polylinePerimeter(loop, true);
        if (perim > 1e-9 && (2 * area) / perim < 0.05) return false;
      }
    }
    return true;
  };

  progress(6);
  // 6. Self-Intersection Repair on closed CUT contours
  let selfIntersectionsRepaired = 0;
  if (options.repairSelfIntersections && cutClosed.length > 0) {
    const repaired: Array<{ entity: CadEntity; sourceLayer: string }> = [];
    for (const item of cutClosed) {
      const s = sampleEntityPoints(item.entity, curveSampleTol);
      if (s.closed && s.pts.length >= 3 && hasSelfIntersection(s.pts, true)) {
        const curvedSrc = entityHasCurvedSource(item.entity);
        // Shift to local origin before 2D boolean union + area validation so large coordinates (e.g. X=1e11)
        // retain full 53-bit IEEE-754 precision. For extreme aspect-ratio contours (e.g. 1e8 x 0.04 mm), also
        // normalize both axes into [0, 1000] during planar splitting (affine-invariant for 2D booleans) so
        // `booleanLoops2D`'s diagonal snap tolerance never collapses the narrow axis!
        const bb = bboxOfPts(s.pts);
        const ox = bb ? bb.minX : s.pts[0].x;
        const oy = bb ? bb.minY : s.pts[0].y;
        const dx = bb ? bb.maxX - bb.minX : 0;
        const dy = bb ? bb.maxY - bb.minY : 0;
        const aniso = dx > 1e-9 && dy > 1e-9 && Math.max(dx / dy, dy / dx) > 1000;
        const sx = aniso ? 1000 / dx : 1;
        const sy = aniso ? 1000 / dy : 1;
        const localPts = s.pts.map((p) => ({ x: (p.x - ox) * sx, y: (p.y - oy) * sy }));
        const fixedLoops = booleanLoops2D([localPts], [], 'union')
          .map((loop) => (aniso ? loop.map((p) => ({ x: p.x / sx, y: p.y / sy })) : loop))
          .filter((loop) => isValidBooleanLoop(loop, curvedSrc))
          .map((loop) => loop.map((p) => ({ x: p.x + ox, y: p.y + oy })));
        if (fixedLoops.length > 0) {
          selfIntersectionsRepaired++;
          retireTag(item.entity, bb);
          let firstLoop = true;
          for (const loop of fixedLoops) {
            const newId = createId();
            if (curvedSrc) curvedSourceIds.add(newId);
            const fixedEnt: CadEntity = {
              id: newId,
              type: 'polyline',
              layer: item.entity.layer,
              color: item.entity.color,
              colorAci: item.entity.colorAci,
              linetype: 'CONTINUOUS',
              lineweight: item.entity.lineweight,
              ltscale: 1,
              visible: true,
              vertices: loop.map((p) => ({ x: p.x, y: p.y })),
              closed: true,
            };
            tagChange(fixedEnt, { kind: 'repaired', sub: 'self-x', item: firstLoop, bbox: bb ?? undefined });
            firstLoop = false;
            repaired.push({ sourceLayer: item.sourceLayer, entity: fixedEnt });
          }
          continue;
        }
      }
      repaired.push(item);
    }
    cutClosed = repaired;
  }

  progress(7);
  // 7. Merge Overlapping / Crossing Closed CUT Contours (Only crossing clusters are Boolean-united!)
  let mergedOverlapGroups = 0;
  if (options.mergeOverlappingCuts !== 'off' && cutClosed.length >= 2) {
    const loopData = cutClosed.map((item) => {
      const s = sampleEntityPoints(item.entity, curveSampleTol);
      return { item, pts: s.pts, bbox: bboxOfPts(s.pts) };
    });

    // Build adjacency list of crossing closed loops (disjoint & strictly nested loops stay untouched!)
    const adj: number[][] = Array.from({ length: loopData.length }, () => []);
    for (let i = 0; i < loopData.length; i++) {
      const bi = loopData[i].bbox;
      if (!bi || loopData[i].pts.length < 3) continue;
      for (let j = i + 1; j < loopData.length; j++) {
        if (options.mergeOverlappingCuts === 'same-layer' && loopData[i].item.sourceLayer !== loopData[j].item.sourceLayer) {
          continue;
        }
        const bj = loopData[j].bbox;
        if (!bj || loopData[j].pts.length < 3 || !bboxesOverlap(bi, bj)) continue;
        if (findFirstLoopCrossing(loopData[i].pts, loopData[j].pts, bi, bj)) {
          adj[i].push(j);
          adj[j].push(i);
        }
      }
    }

    const visited = new Uint8Array(loopData.length);
    const merged: Array<{ entity: CadEntity; sourceLayer: string }> = [];

    for (let i = 0; i < loopData.length; i++) {
      if (visited[i]) continue;
      if (adj[i].length === 0) {
        visited[i] = 1;
        merged.push(loopData[i].item);
        continue;
      }
      // BFS connected component of crossing loops (cap single Boolean cluster to 40 loops for responsiveness)
      const cluster: number[] = [];
      const queue: number[] = [i];
      visited[i] = 1;
      while (queue.length > 0 && cluster.length < 40) {
        const cur = queue.shift()!;
        cluster.push(cur);
        for (const nxt of adj[cur]) {
          if (!visited[nxt] && cluster.length + queue.length < 40) {
            visited[nxt] = 1;
            queue.push(nxt);
          }
        }
      }
      if (cluster.length >= 2) {
        // Pairwise sequential union across the crossing cluster (in local coordinates for full float64 precision)
        const refPt = loopData[cluster[0]].pts[0];
        const ox = refPt ? refPt.x : 0;
        const oy = refPt ? refPt.y : 0;
        let acc: Point2D[][] = [loopData[cluster[0]].pts.map((p) => ({ x: p.x - ox, y: p.y - oy }))];
        for (let k = 1; k < cluster.length; k++) {
          const next = booleanLoops2D(
            acc,
            [loopData[cluster[k]].pts.map((p) => ({ x: p.x - ox, y: p.y - oy }))],
            'union',
          );
          if (next.length > 0) acc = next;
        }
        const clusterCurved = cluster.some((idx) => entityHasCurvedSource(loopData[idx].item.entity));
        const validAcc = acc
          .filter((loop) => isValidBooleanLoop(loop, clusterCurved))
          .map((loop) => loop.map((p) => ({ x: p.x + ox, y: p.y + oy })));
        if (validAcc.length > 0) {
          mergedOverlapGroups++;
          const baseItem = loopData[cluster[0]].item;
          let clusterBox: BBox | null = null;
          for (const idx of cluster) {
            clusterBox = unionBBox(clusterBox, loopData[idx].bbox);
            retireTag(loopData[idx].item.entity, loopData[idx].bbox);
          }
          let firstLoop = true;
          for (const loop of validAcc) {
            const newId = createId();
            if (clusterCurved) curvedSourceIds.add(newId);
            const mergedEnt: CadEntity = {
              id: newId,
              type: 'polyline',
              layer: baseItem.entity.layer,
              color: baseItem.entity.color,
              colorAci: baseItem.entity.colorAci,
              linetype: 'CONTINUOUS',
              lineweight: baseItem.entity.lineweight,
              ltscale: 1,
              visible: true,
              vertices: loop.map((p) => ({ x: p.x, y: p.y })),
              closed: true,
            };
            tagChange(mergedEnt, { kind: 'repaired', sub: 'merge', item: firstLoop, bbox: clusterBox ?? undefined });
            firstLoop = false;
            merged.push({ sourceLayer: baseItem.sourceLayer, entity: mergedEnt });
          }
        } else {
          for (const idx of cluster) merged.push(loopData[idx].item);
        }
      } else {
        merged.push(loopData[i].item);
      }
    }
    cutClosed = merged;
  }

  // 7b. Laser-Heal (F-002): micro-notches and ultra-sharp corners on straight-edged closed CUT contours
  // (polylines without arcs and without curved provenance, so sampled curves are never touched).
  let notchesRemoved = 0;
  let cornersBlunted = 0;
  const healNotchMm = options.healNotchMm ?? 0;
  const healCornerFlatMm = options.healCornerFlatMm ?? 0;
  if (healNotchMm > 0 || healCornerFlatMm > 0) {
    const spotR = Math.max(0.5, healNotchMm * 2, healCornerFlatMm * 4);
    const isCandidate = (e: CadEntity): e is PolylineEntity =>
      e.type === 'polyline' && e.closed && !entityHasCurvedSource(e) && e.vertices.length >= 3;
    // Which side is material: holes (odd depth) have it outside. Only built when there is a candidate at all.
    let holeSet: Set<CadEntity> | null = null;
    if (healCornerFlatMm > 0 && cutClosed.some((c) => isCandidate(c.entity))) {
      holeSet = new Set(
        buildLoopHierarchy(cutClosed, Math.max(0.05, sampleTol), Boolean(options.laserHeal))
          .filter((r) => r.depth % 2 === 1)
          .map((r) => r.entity),
      );
    }
    cutClosed = cutClosed.map((item) => {
      const e = item.entity;
      if (!isCandidate(e)) return item;
      const h = healPolygonNotchesAndCorners(e.vertices, healNotchMm, healCornerFlatMm, !(holeSet?.has(e) ?? false));
      if (h.notchSpots.length === 0 && h.cornerSpots.length === 0) return item;
      const healed: CadEntity = { ...e, id: createId(), vertices: h.pts.map((p) => ({ x: p.x, y: p.y })), closed: true };
      retireTag(e);
      // Highlight the contour; every notch / corner is its own located spot (zoom target).
      tagChange(healed, { kind: 'repaired', sub: h.notchSpots.length > 0 ? 'notch' : 'corner', item: false });
      for (const p of h.notchSpots) {
        if (!countIfCapped('repaired', 'notch')) pushChange({ kind: 'repaired', sub: 'notch', at: p, bbox: pointBox(p, spotR) });
      }
      for (const p of h.cornerSpots) {
        if (!countIfCapped('repaired', 'corner')) pushChange({ kind: 'repaired', sub: 'corner', at: p, bbox: pointBox(p, spotR) });
      }
      notchesRemoved += h.notchSpots.length;
      cornersBlunted += h.cornerSpots.length;
      return { entity: healed, sourceLayer: item.sourceLayer };
    });
  }

  progress(8);
  // 8. Floating Inner Islands (Drop-Out Prevention via Stencil Bridges or Move to Score/Engrave)
  let islandsBridged = 0;
  let islandsMovedToMark = 0;
  let narrowBridgesCount = 0;
  const bridgePoints: Point2D[] = [];

  if (cutClosed.length >= 3 && options.floatingIslands !== 'warn') {
    const hierarchy = buildLoopHierarchy(cutClosed, curveSampleTol, Boolean(options.laserHeal));
    const floatingIndices = hierarchy
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => r.depth >= 2 && r.depth % 2 === 0 && r.parentIdx >= 0);

    if (floatingIndices.length > 0) {
      if (options.floatingIslands === 'to-score' || options.floatingIslands === 'to-engrave') {
        const dropSet = new Set(floatingIndices.map((x) => x.idx));
        // Also move descendant holes inside dropped floating islands so depth-3 holes are never stranded on CUT
        let addedDesc = true;
        while (addedDesc) {
          addedDesc = false;
          for (let i = 0; i < hierarchy.length; i++) {
            if (!dropSet.has(i) && hierarchy[i].parentIdx >= 0 && dropSet.has(hierarchy[i].parentIdx)) {
              dropSet.add(i);
              addedDesc = true;
            }
          }
        }
        const nextClosed: Array<{ entity: CadEntity; sourceLayer: string }> = [];
        for (let i = 0; i < hierarchy.length; i++) {
          if (dropSet.has(i)) {
            if (options.floatingIslands === 'to-score') scoreItems.push(hierarchy[i].entity);
            else engraveItems.push(hierarchy[i].entity);
            const isIsland = hierarchy[i].depth >= 2 && hierarchy[i].depth % 2 === 0;
            tagChange(hierarchy[i].entity, {
              kind: 'relayered',
              sub: options.floatingIslands === 'to-score' ? 'island-score' : 'island-engrave',
              item: isIsland,
              bbox: hierarchy[i].bbox,
            });
            if (isIsland) islandsMovedToMark++;
          } else {
            nextClosed.push({ entity: hierarchy[i].entity, sourceLayer: hierarchy[i].sourceLayer });
          }
        }
        cutClosed = nextClosed;
      } else if (options.floatingIslands === 'bridge') {
        // Group floating islands by their enclosing parent hole index
        const byHole = new Map<number, number[]>();
        for (const { r, idx } of floatingIndices) {
          const list = byHole.get(r.parentIdx) ?? [];
          list.push(idx);
          byHole.set(r.parentIdx, list);
        }

        const replaced = new Set<number>();
        const bridgeReplacements: Array<{ entity: CadEntity; sourceLayer: string }> = [];

        // Progress inside this step: finding bridge spans is ~30 % of the work per island, cutting them ~70 %.
        const islandTotal = Math.max(1, floatingIndices.length);
        let islandsSearched = 0;
        let islandsInDoneHoles = 0;
        let islandsInHole = 0;
        const bridgeProgress = (cutFraction: number): void => {
          if (!onProgress) return;
          progress(8, (0.3 * islandsSearched + 0.7 * (islandsInDoneHoles + islandsInHole * cutFraction)) / islandTotal);
        };

        for (const [holeIdx, islandIdxs] of byHole.entries()) {
          islandsInDoneHoles += islandsInHole;
          islandsInHole = islandIdxs.length;
          const hole = hierarchy[holeIdx];
          const bridgeRects: Point2D[][] = [];
          const placedBridges: Array<{ a: Point2D; b: Point2D; extIsland: number; extHole: number; islandDepth: number }> = [];
          const pendingBridgePts: Point2D[] = [];
          const inputLoops: Point2D[][] = [hole.pts];

          // Include `hole.pts` itself so opposing arms of non-convex C/U-shaped holes clamp `extHole`
          const outerObstacleLoops = hierarchy
            .filter((_, idx) => !islandIdxs.includes(idx))
            .map((r) => r.pts);

          // One exact edge grid over all islands in this hole replaces scanning every sibling for every candidate.
          const islandGrid = islandIdxs.length > 1 ? new LoopEdgeGrid(islandIdxs.map((idx) => hierarchy[idx].pts)) : null;
          // And one exact nearest-edge index over the hole outline, for the span search of every island in it.
          const holeIndex = new NearestLoopEdge(hole.pts);
          // Islands that got at least one bridge (to the hole edge; with `holdInnerIslands` also the islands held through
          // a neighbour), and the bridges between islands.
          const directHeld = new Uint8Array(islandIdxs.length);
          const chainRects: Point2D[][] = [];
          for (let k = 0; k < islandIdxs.length; k++) {
            const iIdx = islandIdxs[k];
            const isl = hierarchy[iIdx];
            inputLoops.push(isl.pts);
            const spans = findBestBridgeSpans(
              isl.pts,
              hole.pts,
              Math.max(0.5, options.bridgeWidthMm),
              options.bridgeCount,
              islandGrid ? { grid: islandGrid, self: k } : null,
              holeIndex,
            );
            for (const sp of spans) {
              const islandObstacleLoops: Array<readonly Point2D[]> = [isl.pts];
              for (const hItem of hierarchy) {
                if (hItem.parentIdx === iIdx && hItem.pts.length >= 3) islandObstacleLoops.push(hItem.pts);
              }
              const built = buildBridgeRect(
                sp.a,
                sp.b,
                Math.max(0.5, options.bridgeWidthMm),
                isl.pts,
                hole.pts,
                outerObstacleLoops,
                islandObstacleLoops,
              );
              if (built.rect.length === 4) {
                directHeld[k] = 1;
                bridgeRects.push(built.rect);
                placedBridges.push({
                  a: sp.a,
                  b: sp.b,
                  extIsland: built.extIsland,
                  extHole: built.extHole,
                  islandDepth: built.islandDepth,
                });
                pendingBridgePts.push({ x: (sp.a.x + sp.b.x) * 0.5, y: (sp.a.y + sp.b.y) * 0.5 });
              }
            }
            islandsSearched++;
            bridgeProgress(0);
          }

          // Inner islands (laser-broer-indre-oeer): an island with no bridge to the hole edge is bridged to a
          // neighbour that is already held, ring by ring from the edge inwards, so every bridge ends on something
          // that is itself held. Islands already bridged above keep exactly the bridges they had.
          if (options.holdInnerIslands === true && directHeld.includes(0)) {
            const n = islandIdxs.length;
            // Loops 0..n-1 are the islands, loop n is the hole edge (always held).
            const chainGrid = new LoopEdgeGrid([...islandIdxs.map((idx) => hierarchy[idx].pts), hole.pts]);
            // An island that a placed bridge already overlaps hangs on that bridge (beta.35 did not count it as
            // loose either): it is held, and needs no bridge of its own.
            for (let k = 0; k < n; k++) {
              if (!directHeld[k] && overlapsAnyRect(hierarchy[islandIdxs[k]], bridgeRects)) directHeld[k] = 1;
            }
            const held = new Uint8Array(n + 1);
            held.set(directHeld);
            held[n] = 1;
            const reqW = Math.max(0.5, options.bridgeWidthMm);
            const pending: Array<{ k: number; candidates: BridgeCandidate[]; totalPerim: number }> = [];
            for (let k = 0; k < n; k++) {
              if (directHeld[k]) continue;
              const c = chainBridgeCandidates(hierarchy[islandIdxs[k]].pts, reqW, chainGrid, k);
              if (c.candidates.length > 0) pending.push({ k, ...c });
            }
            const obstaclesOf = (iIdx: number): Point2D[][] => {
              const out: Point2D[][] = [hierarchy[iIdx].pts];
              for (const hItem of hierarchy) {
                if (hItem.parentIdx === iIdx && hItem.pts.length >= 3) out.push(hItem.pts);
              }
              return out;
            };
            // Grow from the hole edge, shortest bridge first (like Prim's spanning tree): each step attaches the
            // waiting island whose shortest span to an already held outline is the shortest of all, so islands are
            // tied to their nearest held neighbour instead of a far one that happened to be held first.
            const done = new Uint8Array(pending.length);
            for (;;) {
              let pick = -1;
              let pickD = Infinity;
              for (let q = 0; q < pending.length; q++) {
                if (done[q]) continue;
                for (const c of pending[q].candidates) {
                  if (c.d < pickD && held[c.target ?? -1] === 1) {
                    pickD = c.d;
                    pick = q;
                  }
                }
              }
              if (pick < 0) break;
              done[pick] = 1;
              const p = pending[pick];
              const pool = p.candidates.filter((c) => held[c.target ?? -1] === 1);
              const spans = pickChainBridgeSpans(pool, p.totalPerim, reqW, options.bridgeCount);
              const iIdx = islandIdxs[p.k];
              const isl = hierarchy[iIdx];
              let any = false;
              for (const sp of spans) {
                const toEdge = sp.target === n;
                const farPts = toEdge ? hole.pts : hierarchy[islandIdxs[sp.target!]].pts;
                const built = buildBridgeRect(
                  sp.a,
                  sp.b,
                  reqW,
                  isl.pts,
                  farPts,
                  toEdge ? outerObstacleLoops : obstaclesOf(islandIdxs[sp.target!]),
                  obstaclesOf(iIdx),
                  !toEdge,
                );
                if (built.rect.length !== 4) continue;
                any = true;
                chainRects.push(built.rect);
                placedBridges.push({
                  a: sp.a,
                  b: sp.b,
                  extIsland: built.extIsland,
                  extHole: built.extHole,
                  islandDepth: built.islandDepth,
                });
                pendingBridgePts.push({ x: (sp.a.x + sp.b.x) * 0.5, y: (sp.a.y + sp.b.y) * 0.5 });
              }
              if (any) {
                held[p.k] = 1;
                directHeld[p.k] = 1;
              }
            }
          }

          if (bridgeRects.length > 0 || chainRects.length > 0) {
            // Shift hole/island loops and bridge rectangles to local origin before `booleanLoops2D` +
            // `isValidBooleanLoop` so large coordinates (e.g. X = 1e12) keep full float64 precision!
            // Subtract bridge rectangles sequentially so overlapping bridges always union (`A \ B \ C = A \ (B U C)`)
            // and can NEVER cancel each other out under even-odd clip semantics!
            const refPt = hole.pts[0] ?? inputLoops[0]?.[0];
            const ox = refPt ? refPt.x : 0;
            const oy = refPt ? refPt.y : 0;
            // F-031: `subtractEachLoops2D` returns exactly what subtracting the bridges one by one with
            // `booleanLoops2D` returns, but re-traces only the loops each bridge touches.
            const localInput = inputLoops.map((lp) => lp.map((p) => ({ x: p.x - ox, y: p.y - oy })));
            let bridgedLoops: Point2D[][] =
              bridgeRects.length > 0
                ? subtractEachLoops2D(
                    localInput,
                    bridgeRects.map((br) => br.map((p) => ({ x: p.x - ox, y: p.y - oy }))),
                    { onStep: onProgress ? (done, total) => bridgeProgress(done / total) : undefined },
                  )
                : localInput;
            if (chainRects.length > 0) {
              // Bridges between islands go in one subtraction: one by one, each would re-trace the whole merged
              // hole outline again (a tree of bridges keeps it in one piece). Overlapping ones are united first,
              // so they cannot cancel out under even-odd fill.
              bridgedLoops = booleanLoops2D(
                bridgedLoops,
                unionOverlappingRects(chainRects.map((br) => br.map((p) => ({ x: p.x - ox, y: p.y - oy })))),
                'subtract',
              );
            }
            const bridgeCurved =
              entityHasCurvedSource(hole.entity) || islandIdxs.some((iIdx) => entityHasCurvedSource(hierarchy[iIdx].entity));
            bridgedLoops = bridgedLoops
              .filter((loop) => isValidBooleanLoop(loop, bridgeCurved))
              .map((loop) => loop.map((p) => ({ x: p.x + ox, y: p.y + oy })));
            const straightParts = options.laserHeal
              ? [hole.entity, ...islandIdxs.map((iIdx) => hierarchy[iIdx].entity)]
                  .filter((e): e is PolylineEntity => e.type === 'polyline' && e.vertices.length >= 4 && !entityHasCurvedSource(e))
                  .map((e) => new Set(e.vertices.map(vertexKey)))
              : [];
            const loopGroup = straightParts.length > 0 ? { parts: straightParts, counted: new Set<number>() } : null;
            if (bridgedLoops.length > 0) {
              // Verify actual physical neck width across ALL placed bridges (both 1-bridge C-cutouts
              // and 2+-bridge split cutouts) against requested bridgeWidthMm.
              const reqW = Math.max(0.5, options.bridgeWidthMm);
              let minNeck = Infinity;
              // Where the narrowest neck was measured (for the "Needs attention" spot).
              let neckAt: Point2D | null = null;
              // F-031: an exact edge grid over the bridged loops answers the probes (even-odd inside test, first ray
              // hit) without scanning every loop for every probe.
              const neckGrid = new LoopEdgeGrid(bridgedLoops);
              for (const pb of placedBridges) {
                const dx = pb.b.x - pb.a.x;
                const dy = pb.b.y - pb.a.y;
                const len = Math.hypot(dx, dy);
                if (len < 1e-6) continue;
                const ux = dx / len;
                const uy = dy / len;
                const nPos = { x: -uy, y: ux };
                const nNeg = { x: uy, y: -ux };
                const rem = Math.max(0, pb.islandDepth - pb.extIsland);
                // Probe strictly at the bridge seat junction (within <= 0.15 mm of `p0`, scaled down
                // proportionally for ultra-thin islands) plus across the bridge span — NEVER 80% across
                // the far back tip of a tapered triangle or small circular island!
                const probeOffsets = [
                  ...(rem > 1e-4
                    ? [
                        -pb.extIsland - Math.min(0.03, rem * 0.25),
                        -pb.extIsland - Math.min(0.15, rem * 0.5),
                      ]
                    : []),
                  len * 0.05,
                  len * 0.25,
                  len * 0.5,
                  len * 0.75,
                  len * 0.95,
                  len + pb.extHole + 0.03,
                ];
                const lateralOffsets = [0, 1e-4, -1e-4, 1e-3, -1e-3];
                for (const s of probeOffsets) {
                  const basePt = { x: pb.a.x + ux * s, y: pb.a.y + uy * s };
                  // Evaluate centerline plus tiny lateral perturbations (±0.0001 / ±0.001 mm): total chord width
                  // `dPlus + dMinus` is invariant inside a healthy solid, while stepping off a boundary-lying
                  // centerline (e.g. asymmetric horizontal sliver triangle) reveals the exact true neck width.
                  for (const lat of lateralOffsets) {
                    const pt = lat === 0 ? basePt : { x: basePt.x + nPos.x * lat, y: basePt.y + nPos.y * lat };
                    if (neckGrid.insideEvenOdd(pt)) continue;
                    const dPlus = neckGrid.rayFirstHit(pt, nPos, 1e-6);
                    const dMinus = neckGrid.rayFirstHit(pt, nNeg, 1e-6);
                    if (Number.isFinite(dPlus) && Number.isFinite(dMinus)) {
                      const neck = dPlus + dMinus;
                      if (neck < minNeck) {
                        minNeck = neck;
                        neckAt = pt;
                      }
                    }
                  }
                }
              }
              if (bridgedLoops.length >= 2) {
                // Only inspect vertices inside a placed bridge's axial corridor `s in [-extIsland, len]`
                // (never behind `b` where `s > len`), so pre-existing thin walls behind a C-hole anchor
                // are reported by thin-web QA rather than misattributed as narrow stencil bridges.
                const isInBridgeCorridor = (pt: Point2D): boolean =>
                  placedBridges.some((pb) => {
                    const dx = pb.b.x - pb.a.x;
                    const dy = pb.b.y - pb.a.y;
                    const len = Math.hypot(dx, dy);
                    if (len < 1e-6) return false;
                    const ux = dx / len;
                    const uy = dy / len;
                    const s = (pt.x - pb.a.x) * ux + (pt.y - pb.a.y) * uy;
                    if (s < -pb.extIsland - 0.1 || s > len - 1e-3) return false;
                    const perp = Math.abs(-(pt.x - pb.a.x) * uy + (pt.y - pb.a.y) * ux);
                    return perp <= reqW * 1.25;
                  });
                // F-031: the same scan as before (loop pairs in order, vertices in order), but each loop's bounding
                // box, corridor vertices and segment index are computed once instead of once per pair, and
                // vertices are pre-filtered by the corridors' bounding boxes (a vertex outside every box fails
                // `isInBridgeCorridor` anyway).
                const corridorBoxes = placedBridges.map((pb) => {
                  const dx = pb.b.x - pb.a.x;
                  const dy = pb.b.y - pb.a.y;
                  const len = Math.hypot(dx, dy);
                  if (len < 1e-6) return null;
                  const ux = dx / len;
                  const uy = dy / len;
                  const s0 = -pb.extIsland - 0.1;
                  const s1 = len - 1e-3;
                  const w = reqW * 1.25;
                  const xs = [s0, s1].flatMap((sv) => [pb.a.x + ux * sv - uy * w, pb.a.x + ux * sv + uy * w]);
                  const ys = [s0, s1].flatMap((sv) => [pb.a.y + uy * sv + ux * w, pb.a.y + uy * sv - ux * w]);
                  const pad = 1e-6 * (1 + Math.abs(pb.a.x) + Math.abs(pb.a.y) + len + w);
                  return {
                    minX: Math.min(...xs) - pad,
                    minY: Math.min(...ys) - pad,
                    maxX: Math.max(...xs) + pad,
                    maxY: Math.max(...ys) + pad,
                  };
                });
                const mayBeInCorridor = (pt: Point2D): boolean =>
                  corridorBoxes.some(
                    (bb) => bb !== null && pt.x >= bb.minX && pt.x <= bb.maxX && pt.y >= bb.minY && pt.y <= bb.maxY,
                  );
                const loopBoxes = bridgedLoops.map((lp) => bboxOfPts(lp));
                const corridorVerts: Array<number[] | undefined> = [];
                const corridorOf = (li: number): number[] => {
                  let list = corridorVerts[li];
                  if (!list) {
                    list = [];
                    const lp = bridgedLoops[li];
                    const bb = loopBoxes[li];
                    const any = bb !== null && corridorBoxes.some((cb) => cb !== null && bboxesOverlap(bb, cb));
                    if (any) {
                      for (let i = 0; i < lp.length; i++) {
                        if (mayBeInCorridor(lp[i]) && isInBridgeCorridor(lp[i])) list.push(i);
                      }
                    }
                    corridorVerts[li] = list;
                  }
                  return list;
                };
                const segIndexes: Array<SegSpatialIndex | undefined> = [];
                const segIndexOf = (li: number): SegSpatialIndex =>
                  (segIndexes[li] ??= buildSegSpatialIndex(bridgedLoops[li], true, null, Math.max(reqW, 1)));
                for (let a = 0; a < bridgedLoops.length; a++) {
                  const bbA = loopBoxes[a];
                  if (!bbA) continue;
                  for (let b = a + 1; b < bridgedLoops.length; b++) {
                    const bbB = loopBoxes[b];
                    if (!bbB || !bboxesOverlap(bbA, bbB, reqW)) continue;
                    const fromA = corridorOf(a);
                    if (fromA.length > 0) {
                      const idxB = segIndexOf(b);
                      for (const vi of fromA) {
                        const pt = bridgedLoops[a][vi];
                        const res = pointToIndexedBoundaryDist(pt, bridgedLoops[b], idxB, reqW);
                        if (res.closest && isInBridgeCorridor(res.closest) && res.d < minNeck) {
                          minNeck = res.d;
                          neckAt = { x: (pt.x + res.closest.x) * 0.5, y: (pt.y + res.closest.y) * 0.5 };
                        }
                      }
                    }
                    const fromB = corridorOf(b);
                    if (fromB.length > 0) {
                      const idxA = segIndexOf(a);
                      for (const vi of fromB) {
                        const pt = bridgedLoops[b][vi];
                        const res = pointToIndexedBoundaryDist(pt, bridgedLoops[a], idxA, reqW);
                        if (res.closest && isInBridgeCorridor(res.closest) && res.d < minNeck) {
                          minNeck = res.d;
                          neckAt = { x: (pt.x + res.closest.x) * 0.5, y: (pt.y + res.closest.y) * 0.5 };
                        }
                      }
                    }
                  }
                }
              }
              if (Number.isFinite(minNeck) && minNeck < reqW * 0.75) {
                narrowBridgesCount++;
                // Anchor on the narrowest neck itself (probes run on `bridgedLoops`, already back in world mm), so
                // "Needs attention" zooms right onto the narrowed bridge rather than the middle of the island.
                const neckSpot = neckAt ?? (placedBridges[0] ? { x: (placedBridges[0].a.x + placedBridges[0].b.x) * 0.5, y: (placedBridges[0].a.y + placedBridges[0].b.y) * 0.5 } : null);
                if (neckSpot) pushChange({ kind: 'warning', sub: 'narrow-bridge', at: neckSpot, bbox: pointBox(neckSpot, reqW * 3) });
                else pushChange({ kind: 'warning', sub: 'narrow-bridge', at: bboxCenter(hole.bbox), bbox: hole.bbox });
              }
              bridgePoints.push(...pendingBridgePts);
              for (const pb of placedBridges) {
                const mid = { x: (pb.a.x + pb.b.x) * 0.5, y: (pb.a.y + pb.b.y) * 0.5 };
                // Zoom box = the tab itself (its span plus ~1.5 bridge widths), never wider than the tab area.
                const padW = reqW * 1.5;
                pushChange({
                  kind: 'bridge',
                  sub: 'bridge',
                  at: mid,
                  bbox: {
                    minX: Math.min(pb.a.x, pb.b.x) - padW,
                    minY: Math.min(pb.a.y, pb.b.y) - padW,
                    maxX: Math.max(pb.a.x, pb.b.x) + padW,
                    maxY: Math.max(pb.a.y, pb.b.y) + padW,
                  },
                });
              }
              replaced.add(holeIdx);
              retireTag(hole.entity, hole.bbox);
              for (let k = 0; k < islandIdxs.length; k++) {
                const iIdx = islandIdxs[k];
                replaced.add(iIdx);
                retireTag(hierarchy[iIdx].entity, hierarchy[iIdx].bbox);
                // Only islands that are held count as bridged (laser-broer-optaelling): beta.35 counted every island in
                // the hole, so "12 bridged" showed while 2 stayed loose. With `holdInnerIslands` off, an island that a
                // neighbour's bridge overlaps hangs on that bridge, exactly as the on path marks it above.
                if (
                  directHeld[k] === 1 ||
                  (options.holdInnerIslands !== true && overlapsAnyRect(hierarchy[iIdx], bridgeRects))
                )
                  islandsBridged++;
              }
              for (const loop of bridgedLoops) {
                if (loop.length < 3) continue;
                const newId = createId();
                engineMadeIds.add(newId);
                if (bridgeCurved) curvedSourceIds.add(newId);
                if (loopGroup) bridgeLoopSources.set(newId, loopGroup);
                const bridgedEnt: CadEntity = {
                  id: newId,
                  type: 'polyline',
                  layer: hole.entity.layer,
                  color: hole.entity.color,
                  colorAci: hole.entity.colorAci,
                  linetype: 'CONTINUOUS',
                  lineweight: hole.entity.lineweight,
                  ltscale: 1,
                  visible: true,
                  vertices: loop.map((p) => ({ x: p.x, y: p.y })),
                  closed: true,
                };
                // Not highlighted as a whole: a bridged room/island outline can be most of a drawing (user-test R4) —
                // the change is the tabs themselves, located and marked one per tab above.
                bridgeReplacements.push({ sourceLayer: hole.sourceLayer, entity: bridgedEnt });
              }
            }
          }
        }

        if (replaced.size > 0) {
          const nextClosed: Array<{ entity: CadEntity; sourceLayer: string }> = [];
          for (let i = 0; i < hierarchy.length; i++) {
            if (!replaced.has(i)) nextClosed.push({ entity: hierarchy[i].entity, sourceLayer: hierarchy[i].sourceLayer });
          }
          nextClosed.push(...bridgeReplacements);
          cutClosed = nextClosed;
        }
      }
    }
  }

  progress(9);
  // 9. Curve Optimization (Smooth Tangent Arc Fitting & Micro-Segment Cleanup)
  const markSmoothed = (src: CadEntity, r: { entity: CadEntity; arcsFitted: number }, out: CadEntity) => {
    if (r.arcsFitted <= 0) return;
    smoothedEntities.add(out);
    // Converting an exact curve (circle, Bézier) or an engine-made bridge loop to arcs is format work, not a repair.
    // Laser-Heal: a straight-line part inside a bridge loop whose nodes the fit removes is over-detailed (user test
    // bank-f-002-05): counted once per part, also when the loop holds an exact circle or the part became two loops.
    const group = bridgeLoopSources.get(src.id);
    if (group && src.type === 'polyline') {
      const inKeys = new Set(src.vertices.map(vertexKey));
      const outKeys = r.entity.type === 'polyline' ? new Set(r.entity.vertices.map(vertexKey)) : new Set<string>();
      group.parts.forEach((part, k) => {
        if (group.counted.has(k)) return;
        let removed = 0;
        for (const key of part) if (inKeys.has(key) && !outKeys.has(key) && ++removed >= 3) break;
        if (removed < 3) return;
        group.counted.add(k);
        healSmoothedParts++;
        simplifiedEntities.add(out);
      });
      return;
    }
    if (!engineMadeIds.has(src.id) && countEntityVertices(r.entity) < countEntityVertices(src)) simplifiedEntities.add(out);
  };
  let microSegmentsRemoved = 0;
  let arcsFitted = 0;
  let curveSamplingTruncated = false;
  const optCutClosed: Array<{ entity: CadEntity; sourceLayer: string }> = [];
  for (const item of cutClosed) {
    const r = optimizeEntityCurves(
      item.entity,
      options.curveMode,
      options.curveToleranceMm,
      options.removeMicroSegmentsMm,
      curvedSourceIds.has(item.entity.id),
    );
    microSegmentsRemoved += r.microRemoved;
    arcsFitted += r.arcsFitted;
    if (r.samplingTruncated) curveSamplingTruncated = true;
    const styledCut = styleEntityForRole(r.entity, 'cut');
    carryTag(item.entity, styledCut);
    markSmoothed(item.entity, r, styledCut);
    optCutClosed.push({ entity: styledCut, sourceLayer: item.sourceLayer });
  }
  const optCutOpen: CadEntity[] = [];
  for (const item of cutOpen) {
    const r = optimizeEntityCurves(
      item.entity,
      options.curveMode,
      options.curveToleranceMm,
      options.removeMicroSegmentsMm,
      curvedSourceIds.has(item.entity.id),
    );
    microSegmentsRemoved += r.microRemoved;
    arcsFitted += r.arcsFitted;
    if (r.samplingTruncated) curveSamplingTruncated = true;
    const styledOpen = styleEntityForRole(r.entity, 'cut');
    carryTag(item.entity, styledOpen);
    markSmoothed(item.entity, r, styledOpen);
    optCutOpen.push(styledOpen);
  }
  const optScore: CadEntity[] = [];
  for (const e of scoreItems) {
    const r = optimizeEntityCurves(
      e,
      options.curveMode,
      options.curveToleranceMm,
      options.removeMicroSegmentsMm,
      curvedSourceIds.has(e.id),
    );
    microSegmentsRemoved += r.microRemoved;
    arcsFitted += r.arcsFitted;
    if (r.samplingTruncated) curveSamplingTruncated = true;
    const styledScore = styleEntityForRole(r.entity, 'score');
    carryTag(e, styledScore);
    markSmoothed(e, r, styledScore);
    optScore.push(styledScore);
  }
  const optEngrave: CadEntity[] = [];
  for (const e of engraveItems) {
    const r = optimizeEntityCurves(
      e,
      options.curveMode,
      options.curveToleranceMm,
      options.removeMicroSegmentsMm,
      curvedSourceIds.has(e.id),
    );
    microSegmentsRemoved += r.microRemoved;
    arcsFitted += r.arcsFitted;
    if (r.samplingTruncated) curveSamplingTruncated = true;
    const styledEngrave = styleEntityForRole(r.entity, 'engrave');
    carryTag(e, styledEngrave);
    markSmoothed(e, r, styledEngrave);
    optEngrave.push(styledEngrave);
  }

  // When `exact` curve mode targets a format that must discretize splines/ellipses at export time
  // (DXF R12 for splines/ellipses; SVG for splines), verify sampling budgets up-front so truncation blocks `ready`.
  if (options.curveMode === 'exact' && options.outputFormat !== 'dxf-r2000') {
    const expTol =
      options.outputFormat === 'dxf-r12'
        ? Math.min(0.01, Math.max(0.005, options.curveToleranceMm) * 0.25)
        : Math.max(0.002, options.curveToleranceMm * 0.5);
    const checkExportSampling = (e: CadEntity) => {
      if (e.type === 'spline' || (e.type === 'ellipse' && options.outputFormat === 'dxf-r12')) {
        if (sampleEntityPoints(e, expTol).truncated) curveSamplingTruncated = true;
      }
    };
    for (const c of optCutClosed) checkExportSampling(c.entity);
    for (const c of optCutOpen) checkExportSampling(c);
    for (const s of optScore) checkExportSampling(s);
    for (const g of optEngrave) checkExportSampling(g);
  }

  progress(10);
  // 10. Compute exact final output bounds (`cutBBox` for Fit Cut preview, `allOutBBox` for 1:1 SVG export & dimensions)
  let cutBBox: BBox | null = null;
  let allOutBBox: BBox | null = null;
  // Kept for the change overlay (zoom boxes) so no output entity is measured twice.
  const outBBoxes = new Map<CadEntity, BBox | null>();
  const outBox = (e: CadEntity): BBox | null => {
    const bb = entityExactBBox(e, sampleTol);
    outBBoxes.set(e, bb);
    return bb;
  };
  for (const c of optCutClosed) {
    const bb = outBox(c.entity);
    cutBBox = unionBBox(cutBBox, bb);
    allOutBBox = unionBBox(allOutBBox, bb);
  }
  for (const c of optCutOpen) {
    const bb = outBox(c);
    cutBBox = unionBBox(cutBBox, bb);
    allOutBBox = unionBBox(allOutBBox, bb);
  }
  for (const s of optScore) allOutBBox = unionBBox(allOutBBox, outBox(s));
  for (const g of optEngrave) allOutBBox = unionBBox(allOutBBox, outBox(g));

  progress(11);
  // 11. Final Topology QA & Inside-First Ordering
  const finalLoops = buildLoopHierarchy(optCutClosed, Math.max(0.05, sampleTol), Boolean(options.laserHeal));
  const floatingIslandsAfter = finalLoops.filter((r) => r.depth >= 2 && r.depth % 2 === 0).length;
  for (const r of finalLoops) {
    if (r.depth >= 2 && r.depth % 2 === 0) pushChange({ kind: 'warning', sub: 'island', at: bboxCenter(r.bbox), bbox: r.bbox });
  }

  let selfIntersectionsAfter = 0;
  let qaIncomplete = false;
  for (const item of optCutClosed) {
    const s = sampleEntityPoints(item.entity, Math.max(0.05, sampleTol));
    if (s.truncated) curveSamplingTruncated = true;
    if (s.closed && s.pts.length >= 3) {
      const sx = checkSelfIntersection(s.pts, true);
      if (sx.hit) {
        selfIntersectionsAfter++;
        // Anchor on the crossing itself (not the whole contour), so the zoom lands on it.
        const sbb = bboxOfPts(s.pts);
        if (sx.at) pushChange({ kind: 'warning', sub: 'self-x-left', at: sx.at, bbox: pointBox(sx.at, Math.max(1, options.minWebMm * 2)) });
        else if (sbb) pushChange({ kind: 'warning', sub: 'self-x-left', at: bboxCenter(sbb), bbox: sbb });
      }
      if (sx.truncated) qaIncomplete = true;
    }
  }

  let crossingsAfter = 0;
  let thinWebsCount = 0;
  let tinyFeaturesCount = 0;
  // Holes smaller than the sheet thickness do not cut cleanly (K5): warn with count and size, never remove them.
  const drawingThickness = options.sheetThicknessMm === undefined ? sheetThicknessMm(doc, scopeIds) : null;
  const setThickness = options.sheetThicknessMm ?? drawingThickness;
  const holeLimitFrom: 'thickness' | 'standard' = setThickness && setThickness > 0 ? 'thickness' : 'standard';
  const holeLimitMm = holeLimitFrom === 'thickness' ? (setThickness as number) : options.minFeatureMm;
  let smallHolesCount = 0;
  const smallHoleSizes = new Set<number>();
  const thinWebPoints: Point2D[] = [];

  // Exact unsampled point-to-segment minimum distance between two non-crossing closed loops via spatial grid
  const minEdgeDistBetweenLoops = (
    ptsA: readonly Point2D[],
    ptsB: readonly Point2D[],
    padMm: number,
    bboxA: BBox,
    bboxB: BBox,
  ): { d: number; mid: Point2D | null } => {
    const ovMinX = Math.max(bboxA.minX, bboxB.minX) - padMm;
    const ovMaxX = Math.min(bboxA.maxX, bboxB.maxX) + padMm;
    const ovMinY = Math.max(bboxA.minY, bboxB.minY) - padMm;
    const ovMaxY = Math.min(bboxA.maxY, bboxB.maxY) + padMm;
    const segsB: number[] = [];
    for (let j = 0; j < ptsB.length; j++) {
      const b1 = ptsB[j];
      const b2 = ptsB[(j + 1) % ptsB.length];
      if (Math.max(b1.x, b2.x) < ovMinX || Math.min(b1.x, b2.x) > ovMaxX || Math.max(b1.y, b2.y) < ovMinY || Math.min(b1.y, b2.y) > ovMaxY) {
        continue;
      }
      segsB.push(j);
    }
    const segsA: number[] = [];
    for (let i = 0; i < ptsA.length; i++) {
      const a1 = ptsA[i];
      const a2 = ptsA[(i + 1) % ptsA.length];
      if (Math.max(a1.x, a2.x) < ovMinX || Math.min(a1.x, a2.x) > ovMaxX || Math.max(a1.y, a2.y) < ovMinY || Math.min(a1.y, a2.y) > ovMaxY) {
        continue;
      }
      segsA.push(i);
    }
    if (segsA.length === 0 || segsB.length === 0) return { d: Infinity, mid: null };
    let minD = Infinity;
    let midWeb: Point2D | null = null;
    const cellSize = Math.max(padMm * 2, 0.5);
    const checkPtsAgainstSegs = (srcPts: readonly Point2D[], srcSegs: readonly number[], dstPts: readonly Point2D[], dstSegs: readonly number[]) => {
      const dstIndex = buildSegSpatialIndex(dstPts, true, dstSegs, cellSize);
      for (let si = 0; si < srcSegs.length; si++) {
        const i = srcSegs[si];
        const p1 = srcPts[i];
        const p2 = srcPts[(i + 1) % srcPts.length];
        const r1 = pointToIndexedBoundaryDist(p1, dstPts, dstIndex, padMm);
        if (r1.d < minD && r1.closest) {
          minD = r1.d;
          midWeb = { x: (p1.x + r1.closest.x) * 0.5, y: (p1.y + r1.closest.y) * 0.5 };
        }
        const mid = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
        const r2 = pointToIndexedBoundaryDist(mid, dstPts, dstIndex, padMm);
        if (r2.d < minD && r2.closest) {
          minD = r2.d;
          midWeb = { x: (mid.x + r2.closest.x) * 0.5, y: (mid.y + r2.closest.y) * 0.5 };
        }
      }
    };
    checkPtsAgainstSegs(ptsA, segsA, ptsB, segsB);
    checkPtsAgainstSegs(ptsB, segsB, ptsA, segsA);
    return { d: minD, mid: midWeb };
  };

  for (let i = 0; i < finalLoops.length; i++) {
    const li = finalLoops[i];
    const w = li.bbox.maxX - li.bbox.minX;
    const h = li.bbox.maxY - li.bbox.minY;
    if (li.depth % 2 === 1 && Math.max(w, h) < holeLimitMm - 1e-9) {
      smallHolesCount++;
      smallHoleSizes.add(Math.round(Math.max(w, h) * 100) / 100);
      pushChange({ kind: 'warning', sub: 'small-hole', at: bboxCenter(li.bbox), bbox: pointBox(bboxCenter(li.bbox), Math.max(w, h, holeLimitMm) * 2) });
    } else if (li.depth > 0 && li.depth % 2 === 0 && Math.max(w, h) < options.minFeatureMm) {
      tinyFeaturesCount++;
      pushChange({ kind: 'warning', sub: 'tiny', at: bboxCenter(li.bbox), bbox: pointBox(bboxCenter(li.bbox), Math.max(w, h, options.minFeatureMm) * 2) });
    }

    for (let j = i + 1; j < finalLoops.length; j++) {
      const lj = finalLoops[j];
      const crossHit = bboxesOverlap(li.bbox, lj.bbox) ? findFirstLoopCrossing(li.pts, lj.pts, li.bbox, lj.bbox) : null;
      if (crossHit) {
        crossingsAfter++;
        pushChange({ kind: 'warning', sub: 'crossing', at: crossHit, bbox: pointBox(crossHit, Math.max(1, options.minWebMm * 2)) });
        continue;
      }
      if (options.minWebMm > 0 && bboxesOverlap(li.bbox, lj.bbox, options.minWebMm)) {
        const web = minEdgeDistBetweenLoops(li.pts, lj.pts, options.minWebMm, li.bbox, lj.bbox);
        if (web.d > 0.03 && web.d < options.minWebMm && web.mid) {
          thinWebsCount++;
          if (thinWebPoints.length < 80) thinWebPoints.push(web.mid);
          pushChange({ kind: 'warning', sub: 'thin-web', at: web.mid, bbox: pointBox(web.mid, Math.max(1, options.minWebMm * 3)) });
        }
      }
    }
  }

  // Order closed cut contours deepest-first (inside holes before outer profile!)
  let orderedCutClosed: CadEntity[];
  if (options.insideFirstOrder && finalLoops.length === optCutClosed.length) {
    orderedCutClosed = [...finalLoops].sort((a, b) => b.depth - a.depth || a.area - b.area).map((r) => r.entity);
  } else {
    orderedCutClosed = optCutClosed.map((c) => c.entity);
  }

  const cutEntities: CadEntity[] = [...orderedCutClosed, ...optCutOpen];
  const allEntities: CadEntity[] = [...optEngrave, ...optScore, ...cutEntities];

  // Laser-Heal: gaps between loose ends the joiner closed, each with its own spot so the plan can zoom to every gap it
  // counts. A joined path removed later (duplicate, ignored) took its gap with it: that rule counts it, not this one.
  for (const { gap: g, outId } of outlineGapsJoined) {
    if (removedAfterGaps?.has(outId)) continue;
    microGapsClosed++;
    pushChange({ kind: 'closed', sub: 'gap', at: g.mid, bbox: pointBox(g.mid, Math.max(g.d, 0.25) * 2) });
  }
  let gapsJoined = 0;
  for (const { gap: g, outId } of healGapsJoined) {
    if (removedAfterGaps?.has(outId)) continue;
    gapsJoined++;
    pushChange({ kind: 'closed', sub: 'gap-join', at: g.mid, bbox: pointBox(g.mid, Math.max(g.d, 0.25) * 2) });
  }

  // Build After preview & vertex count
  const afterPreview: AiLaserPreviewPath[] = [];
  const afterOpenEnds: Point2D[] = [];
  let verticesAfter = 0;

  // One pass over the output: preview path + change tag + located change items (bbox only for changed paths).
  let curvesSimplified = 0;
  const pushAfter = (e: CadEntity, role: Exclude<AiLaserRole, 'ignore'>) => {
    verticesAfter += countEntityVertices(e);
    const d = entityToPreviewD(e, previewTol);
    const tag = chgTags.get(e);
    if (tag) chgTags.delete(e);
    const smooth = smoothedEntities.has(e);
    const openEnds = role === 'cut' && !isEntityClosed(e) ? entityEndpoints(e) : null;
    if (openEnds) afterOpenEnds.push(openEnds.start, openEnds.end);
    const entBox = (): BBox | null => outBBoxes.get(e) ?? null;
    if (tag?.item) {
      const box = tag.bbox ?? entBox();
      if (box) pushChange({ kind: tag.kind, sub: tag.sub, at: tag.at ?? bboxCenter(box), bbox: box });
      else changeCounts[tag.kind]++;
    }
    if (smooth) {
      const box = entBox();
      const simplified = simplifiedEntities.has(e);
      // Bridge loops are counted per straight part (healSmoothedParts), not per loop.
      if (simplified && !engineMadeIds.has(e.id)) curvesSimplified++;
      if (box) pushChange({ kind: 'smoothed', sub: simplified ? 'simplified' : 'arcs', at: bboxCenter(box), bbox: box });
      else changeCounts.smoothed++;
    }
    if (openEnds) {
      const box = entBox();
      // Zoom onto both open ends (the gap to close), not the whole path.
      const endsBox: BBox = {
        minX: Math.min(openEnds.start.x, openEnds.end.x),
        minY: Math.min(openEnds.start.y, openEnds.end.y),
        maxX: Math.max(openEnds.start.x, openEnds.end.x),
        maxY: Math.max(openEnds.start.y, openEnds.end.y),
      };
      const endsSpan = Math.max(endsBox.maxX - endsBox.minX, endsBox.maxY - endsBox.minY);
      const useEnds = !box || endsSpan < Math.max(box.maxX - box.minX, box.maxY - box.minY) * 0.5;
      const openBox = useEnds ? pointBox(bboxCenter(endsBox), Math.max(endsSpan * 0.6, 2)) : box;
      pushChange({ kind: 'warning', sub: 'open', at: openEnds.start, bbox: openBox });
    }
    if (!d) return;
    const path: AiLaserPreviewPath = { d, role };
    if (openEnds) path.chg = 'warning';
    else if (tag) path.chg = tag.kind;
    if (smooth) path.smooth = true;
    afterPreview.push(path);
  };
  for (const e of optEngrave) pushAfter(e, 'engrave');
  for (const e of optScore) pushAfter(e, 'score');
  for (const e of cutEntities) pushAfter(e, 'cut');
  // Safety net: a located change whose entity was replaced by a step that did not carry its tag still gets its spot,
  // so a summary line never ends up unclickable.
  for (const [e, t] of chgTags) {
    if (!t.item) continue;
    const box = t.bbox ?? entityExactBBox(e, sampleTol);
    if (box) pushChange({ kind: t.kind, sub: t.sub, at: t.at ?? bboxCenter(box), bbox: box });
    else changeCounts[t.kind]++;
  }
  chgTags.clear();

  progress(12);
  // 12. Warnings & Notes (localized EN / DA with proper singular/plural)
  const pl = (n: number, en1: string, enN: string, da1: string, daN: string) =>
    `${n} ${da ? (n === 1 ? da1 : daN) : n === 1 ? en1 : enN}`;

  // One line per unknown layer, before the others: the file is not laser-ready without a warning until it is chosen.
  for (const l of layers) {
    if (!l.unknown) continue;
    const text = l.effectiveRole === 'engrave' ? LC_STUDIO.planUnknownEngraved : l.effectiveRole === 'score' ? LC_STUDIO.planUnknownScored : LC_STUDIO.planUnknown;
    warnings.push(lcText(text, lang, { name: l.name }));
  }
  if (allEntities.length === 0) {
    warnings.push(
      trBi("No laser output geometry remains. Check layer role overrides or uncheck \"Ignore hidden layers\".", "Ingen laser-geometri tilbage. Tjek lag-mapping eller slå \"Ignorér skjulte lag\" fra.", lang),
    );
  } else if (cutEntities.length === 0) {
    warnings.push(
      trBi("No closed CUT contours found — only SCORE/ENGRAVE paths remain.", "Ingen lukkede CUT-konturer fundet — kun SCORE/ENGRAVE-baner tilbage.", lang),
    );
  }
  if (optCutOpen.length > 0) {
    warnings.push(
      da
        ? `${pl(optCutOpen.length, '', '', 'åben CUT-kontur', 'åbne CUT-konturer')} tilbage — flyt interne detaljer til SCORE eller øg gab-tolerancen.`
        : `${pl(optCutOpen.length, 'open CUT contour', 'open CUT contours', '', '')} ${optCutOpen.length === 1 ? 'remains' : 'remain'} — route internal open details to SCORE or increase micro-gap close tolerance.`,
    );
  }
  // When the repair/merge/bridge option is already on, the warning says it was not enough (never "enable" it).
  if (selfIntersectionsAfter > 0) warnings.push(aiLaserLeftoverWarning('self-x', selfIntersectionsAfter, options.repairSelfIntersections, da));
  if (crossingsAfter > 0) warnings.push(aiLaserLeftoverWarning('crossing', crossingsAfter, options.mergeOverlappingCuts !== 'off', da));
  if (floatingIslandsAfter > 0) warnings.push(aiLaserLeftoverWarning('island', floatingIslandsAfter, options.floatingIslands === 'bridge', da));
  if (narrowBridgesCount > 0) {
    warnings.push(
      da
        ? `${pl(narrowBridgesCount, '', '', 'stensil-bro', 'stensil-broer')} blev smallere end ønsket (${options.bridgeWidthMm} mm) på grund af meget smal ø-geometri.`
        : `${pl(narrowBridgesCount, 'stencil bridge', 'stencil bridges', '', '')} narrowed below requested ${options.bridgeWidthMm} mm due to very small island geometry.`,
    );
  }
  if (thinWebsCount > 0) {
    warnings.push(
      da
        ? `${pl(thinWebsCount, '', '', 'tynd bro', 'tynde broer')} under ${options.minWebMm} mm fundet (markeret i forhåndsvisningen) — risiko for gennembrænding.`
        : `${pl(thinWebsCount, 'narrow web', 'narrow webs', '', '')} thinner than ${options.minWebMm} mm detected (marked in the preview) — risk of burn-through on thin materials.`,
    );
  }
  if (smallHolesCount > 0) warnings.push(aiLaserSmallHoleWarning(smallHolesCount, [...smallHoleSizes].sort((a, b) => a - b), holeLimitMm, holeLimitFrom, lang));
  if (tinyFeaturesCount > 0) {
    warnings.push(
      da
        ? `${pl(tinyFeaturesCount, '', '', 'lille udskæring', 'små udskæringer')} under ${options.minFeatureMm} mm — tjek snitbredde (kerf).`
        : `${pl(tinyFeaturesCount, 'tiny cutout', 'tiny cutouts', '', '')} smaller than ${options.minFeatureMm} mm — verify kerf clearance.`,
    );
  }

  const noteLinks: Array<AiLaserNoteLink | null> = [];
  if (hiddenSkipped > 0) {
    notes.push(
      da
        ? `Udelod ${pl(hiddenSkipped, '', '', 'objekt', 'objekter')} på skjulte Illustrator-lag.`
        : `Skipped ${pl(hiddenSkipped, 'object', 'objects', '', '')} on hidden Illustrator layer(s).`,
    );
    noteLinks.push(null);
  }
  if (dustRemoved > 0) {
    notes.push(
      da
        ? `Slettede ${pl(dustRemoved, '', '', 'mikro-streg / støvkorn', 'mikro-streger / støvkorn')} (< ${healDustMm} mm).`
        : `Deleted ${pl(dustRemoved, 'micro-stroke / dust speck', 'micro-strokes / dust specks', '', '')} (< ${healDustMm} mm).`,
    );
    noteLinks.push({ kind: 'removed', subs: ['dust'] });
  }
  if (microHolesRemoved > 0) {
    notes.push(
      da
        ? `Fjernede ${pl(microHolesRemoved, '', '', 'mikro-hul', 'mikro-huller')} (< ${healMicroHoleMm} mm), som ikke kan skæres.`
        : `Removed ${pl(microHolesRemoved, 'micro-hole', 'micro-holes', '', '')} (< ${healMicroHoleMm} mm) that cannot be cut.`,
    );
    noteLinks.push({ kind: 'removed', subs: ['micro-hole'] });
  }
  if (slitsToScore > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(slitsToScore, '', '', 'tynd spalte', 'tynde spalter')} (< ${healThinSlitMm} mm) til SCORE som én midterlinje.`
        : `Moved ${pl(slitsToScore, 'thin slit', 'thin slits', '', '')} (< ${healThinSlitMm} mm) to SCORE as one centre line.`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['slit'] });
  }
  if (joinedSegments > 0) {
    notes.push(
      da
        ? `Samlede ${pl(joinedSegments, '', '', 'løst segment', 'løse segmenter')} til sammenhængende konturer.`
        : `Joined ${pl(joinedSegments, 'loose segment', 'loose segments', '', '')} into continuous contours.`,
    );
    noteLinks.push({ kind: 'closed', subs: ['join'] });
  }
  if (microGapsClosed > 0) {
    notes.push(
      da
        ? `Lukkede automatisk ${pl(microGapsClosed, '', '', 'lille gab', 'små gab')} (≤ ${options.closeMicroGapMm} mm).`
        : `Auto-closed ${pl(microGapsClosed, 'micro-gap', 'micro-gaps', '', '')} (<= ${options.closeMicroGapMm} mm).`,
    );
    noteLinks.push({ kind: 'closed', subs: ['gap'] });
  }
  if (openInsideRoutedToScore > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(openInsideRoutedToScore, '', '', 'intern åben detaljestreg', 'interne åbne detaljestreger')} til SCORE (intet detaljetab).`
        : `Routed ${pl(openInsideRoutedToScore, 'internal open detail path', 'internal open detail paths', '', '')} to SCORE (zero detail loss).`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['open-in-score'] });
  }
  if (openOutsideRoutedToScore > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(openOutsideRoutedToScore, '', '', 'åben linje', 'åbne linjer')} til SCORE (uden omgivende skærekontur).`
        : `Routed ${pl(openOutsideRoutedToScore, 'open path', 'open paths', '', '')} to SCORE (outside closed CUT contours).`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['open-out-score'] });
  }
  if (openInsideRoutedToEngrave > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(openInsideRoutedToEngrave, '', '', 'intern åben detaljestreg', 'interne åbne detaljestreger')} til ENGRAVE.`
        : `Routed ${pl(openInsideRoutedToEngrave, 'internal open detail path', 'internal open detail paths', '', '')} to ENGRAVE.`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['open-in-engrave'] });
  }
  if (openOutsideRoutedToEngrave > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(openOutsideRoutedToEngrave, '', '', 'åben linje', 'åbne linjer')} til ENGRAVE.`
        : `Routed ${pl(openOutsideRoutedToEngrave, 'open path', 'open paths', '', '')} to ENGRAVE.`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['open-out-engrave'] });
  }
  if (openExpandedToSlots > 0) {
    notes.push(
      da
        ? `Udvidet ${pl(openExpandedToSlots, '', '', 'åben streg', 'åbne streger')} til lukkede skæreslidser.`
        : `Expanded ${pl(openExpandedToSlots, 'open stroke', 'open strokes', '', '')} into closed laser-cut slots.`,
    );
    noteLinks.push({ kind: 'repaired', subs: ['slot'] });
  }
  if (duplicatesRemoved > 0) {
    // Counted in lines the user can find in the drawing (laser-heal-ux-01), in the UI language.
    notes.push(
      trFmt(
        duplicatesRemoved === 1
          ? 'Removed 1 line that was drawn twice or on top of another.'
          : 'Removed {count} lines that were drawn twice or on top of others.',
        { count: duplicatesRemoved },
        lang,
      ),
    );
    noteLinks.push({ kind: 'removed', subs: ['duplicate'] });
  }
  if (openIgnored > 0) {
    notes.push(
      da
        ? `Udelod ${pl(openIgnored, '', '', 'åben linje', 'åbne linjer')} (Ignorér-regel).`
        : `Left out ${pl(openIgnored, 'open path', 'open paths', '', '')} (Ignore rule).`,
    );
    noteLinks.push({ kind: 'removed', subs: ['ignored'] });
  }
  if (selfIntersectionsRepaired > 0) {
    notes.push(
      da
        ? `Rettede ${pl(selfIntersectionsRepaired, '', '', 'selvskærende lukket kontur', 'selvskærende lukkede konturer')}.`
        : `Repaired ${pl(selfIntersectionsRepaired, 'self-intersecting closed contour', 'self-intersecting closed contours', '', '')}.`,
    );
    noteLinks.push({ kind: 'repaired', subs: ['self-x'] });
  }
  if (mergedOverlapGroups > 0) {
    notes.push(
      da
        ? `Samlede ${pl(mergedOverlapGroups, '', '', 'overlappende snitgruppe', 'overlappende snitgrupper')} med 2D Boolean union.`
        : `Merged ${pl(mergedOverlapGroups, 'overlapping cut cluster', 'overlapping cut clusters', '', '')} via 2D Boolean union.`,
    );
    noteLinks.push({ kind: 'repaired', subs: ['merge'] });
  }
  if (notchesRemoved > 0) {
    notes.push(
      da
        ? `Fjernede ${pl(notchesRemoved, '', '', 'mikro-hak', 'mikro-hak')} (≤ ${healNotchMm} mm).`
        : `Removed ${pl(notchesRemoved, 'micro-notch', 'micro-notches', '', '')} (<= ${healNotchMm} mm).`,
    );
    noteLinks.push({ kind: 'repaired', subs: ['notch'] });
  }
  if (cornersBlunted > 0) {
    notes.push(
      da
        ? `Knækkede ${pl(cornersBlunted, '', '', 'ultra-spidst hjørne', 'ultra-spidse hjørner')} (< ${LASER_HEAL_SHARP_CORNER_DEG}°) til en flade på ${healCornerFlatMm} mm.`
        : `Blunted ${pl(cornersBlunted, 'ultra-sharp corner', 'ultra-sharp corners', '', '')} (< ${LASER_HEAL_SHARP_CORNER_DEG}°) to a ${healCornerFlatMm} mm flat.`,
    );
    noteLinks.push({ kind: 'repaired', subs: ['corner'] });
  }
  if (islandsBridged > 0) {
    notes.push(
      da
        ? `Tilføjede ${pl(bridgePoints.length, '', '', 'stensil-bro', 'stensil-broer')} (${options.bridgeWidthMm} mm) til ${pl(islandsBridged, '', '', 'løs indre ø', 'løse indre øer')}.`
        : `Added ${pl(bridgePoints.length, 'stencil bridge tab', 'stencil bridge tabs', '', '')} (${options.bridgeWidthMm} mm) to hold ${pl(islandsBridged, 'floating inner island', 'floating inner islands', '', '')}.`,
    );
    noteLinks.push({ kind: 'bridge', subs: ['bridge'] });
  }
  if (islandsMovedToMark > 0) {
    notes.push(
      da
        ? `Flyttede ${pl(islandsMovedToMark, '', '', 'løs indre ø', 'løse indre øer')} til ${options.floatingIslands === 'to-score' ? 'SCORE' : 'ENGRAVE'}.`
        : `Moved ${pl(islandsMovedToMark, 'floating inner island', 'floating inner islands', '', '')} to ${options.floatingIslands === 'to-score' ? 'SCORE' : 'ENGRAVE'}.`,
    );
    noteLinks.push({ kind: 'relayered', subs: ['island-score', 'island-engrave'] });
  }
  if (arcsFitted > 0) {
    notes.push(
      da
        ? `Tilpassede ${pl(arcsFitted, '', '', 'glat cirkelbue', 'glatte cirkelbuer')} (afvigelse ≤ ${options.curveToleranceMm} mm; knuder ${verticesBefore} → ${verticesAfter}).`
        : `Fitted ${pl(arcsFitted, 'smooth tangent circular arc', 'smooth tangent circular arcs', '', '')} (chord error <= ${options.curveToleranceMm} mm; nodes ${verticesBefore} -> ${verticesAfter}).`,
    );
    noteLinks.push({ kind: 'smoothed', subs: ['arcs', 'simplified'] });
  }
  let scaleNoteIdx: number | undefined;
  if (Math.abs(scaleApplied - 1) > 1e-4) {
    scaleNoteIdx = notes.length;
    notes.push(
      trFmt("Scaled uniformly by {v0}% to target width {v1} mm.", { v0: (scaleApplied * 100).toFixed(1), v1: options.targetWidthMm ?? '' }, lang),
    );
    noteLinks.push(null);
  }

  const finalBox = cutBBox ?? allOutBBox ?? beforeBBox;
  const widthMm = finalBox ? Math.round((finalBox.maxX - finalBox.minX) * 10) / 10 : 0;
  const heightMm = finalBox ? Math.round((finalBox.maxY - finalBox.minY) * 10) / 10 : 0;

  const stats: AiLaserStats = {
    inputEntities: rawItems.length,
    outputEntities: allEntities.length,
    cutCount: cutEntities.length,
    scoreCount: optScore.length,
    engraveCount: optEngrave.length,
    ignoredCount,
    hiddenSkipped,
    openCutsBefore,
    openCutsAfter: optCutOpen.length,
    joinedSegments,
    microGapsClosed,
    gapsJoined,
    openRoutedToScore,
    openRoutedToEngrave,
    openExpandedToSlots,
    duplicatesRemoved,
    microSegmentsRemoved,
    selfIntersectionsBefore,
    selfIntersectionsAfter,
    selfIntersectionsRepaired,
    crossingsBefore,
    crossingsAfter,
    mergedOverlapGroups,
    floatingIslandsBefore,
    floatingIslandsAfter,
    islandsBridged,
    islandsMovedToMark,
    arcsFitted,
    verticesBefore,
    verticesAfter,
    thinWebsCount,
    tinyFeaturesCount,
    dustRemoved,
    microHolesRemoved,
    notchesRemoved,
    cornersBlunted,
    slitsToScore,
    curvesSimplified: curvesSimplified + healSmoothedParts,
    smallHolesCount,
    smallHoleSizesMm: [...smallHoleSizes].sort((a, b) => a - b),
    holeLimitMm: Math.round(holeLimitMm * 1000) / 1000,
    holeLimitFrom,
    widthMm,
    heightMm,
    scaleApplied,
  };

  if (qaIncomplete) {
    warnings.push(
      trBi("Self-intersection QA exceeded the pair-check budget on an extremely dense contour — inspect manually before cutting.", "Selvskæringstjekket ramte beregningsgrænsen på en ekstremt tæt kontur — gennemgå konturerne manuelt før skæring.", lang),
    );
  }
  if (curveSamplingTruncated) {
    warnings.push(
      trBi("Adaptive curve subdivision reached its point/depth budget on an extremely complex NURBS curve — inspect tolerance or export in Exact mode.", "Kurveinddelingen ramte punktbudgettet på en ekstremt kompleks NURBS-kurve — gennemgå tolerance eller brug Exact-tilstand.", lang),
    );
  }

  // Keep the CUT/CUT count and inside-first order independent of the engraving check.
  let engravingCheck: AiLaserResult['engravingCheck'];
  let engravingSpot: AiLaserChange | undefined;
  if (optEngrave.length && optCutClosed.length) {
    const check = checkEngraving(optEngrave, finalLoops, Math.max(0.05, sampleTol));
    if (typeof check === 'string') engravingCheck = check;
    else {
      engravingCheck = 'risk';
      engravingSpot = { kind: 'warning', sub: 'engraving-cut', at: check, bbox: pointBox(check, 5) };
    }
    if (engravingCheck === 'clear' && (finalLoops.length !== optCutClosed.length || optCutOpen.length ||
        qaIncomplete || curveSamplingTruncated || crossingsAfter || selfIntersectionsAfter)) engravingCheck = 'unchecked';
    if (engravingCheck === 'risk') warnings.unshift(trFmt("Engraving touches a cut or lies in a cutout. Part of it may be lost. Check the drawing before cutting.", {}, lang));
    if (engravingCheck === 'unchecked') warnings.unshift(trFmt("Could not verify that the engraving stays on the part. Check the drawing before cutting.", {}, lang));
  }

  const ready =
    (!engravingCheck || engravingCheck === 'clear') &&
    cutEntities.length > 0 &&
    optCutOpen.length === 0 &&
    selfIntersectionsAfter === 0 &&
    crossingsAfter === 0 &&
    floatingIslandsAfter === 0 &&
    !qaIncomplete &&
    !curveSamplingTruncated;

  return {
    units: 'mm',
    options,
    layers,
    cutEntities,
    scoreEntities: optScore,
    engravingCheck,
    engravingSpot,
    engraveEntities: optEngrave,
    allEntities,
    stats,
    warnings,
    notes,
    noteLinks,
    ready,
    scaleNoteIdx,
    preview: {
      bbox: unionBBox(beforeBBox, allOutBBox),
      cutBBox: cutBBox ?? allOutBBox,
      outputBBox: allOutBBox,
      before: beforePreview,
      after: afterPreview,
      beforeOpenEnds,
      afterOpenEnds,
      crossingPoints,
      thinWebPoints,
      bridgePoints,
      changes: changeList,
      changeCounts,
      cappedChanges: [...cappedChanges],
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Apply to Drawing & Multi-Layer Laser Exporters (DXF R12 / DXF R2000 / 1:1 mm SVG)
// ---------------------------------------------------------------------------------------------

export function buildAiLaserDocument(result: AiLaserResult, name = 'laser_ready'): CadDocument {
  const outDoc = createBlankDocument(name, 'mm');
  const existing = new Set(outDoc.layers.map((l) => l.name));
  const ensureLayer = (role: Exclude<AiLaserRole, 'ignore'>, desc: string) => {
    const st = AI_LASER_LAYER_STYLES[role];
    if (!existing.has(st.name)) {
      outDoc.layers.push({
        name: st.name,
        color: st.color,
        colorAci: st.aci,
        linetype: 'CONTINUOUS',
        lineweight: role === 'cut' ? 0.1 : 0.15,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
        description: desc,
      });
      existing.add(st.name);
    }
  };
  if (result.cutEntities.length > 0) ensureLayer('cut', 'Laser through-cut contours (CUT)');
  if (result.scoreEntities.length > 0) ensureLayer('score', 'Laser vector score / mark paths (SCORE)');
  if (result.engraveEntities.length > 0) ensureLayer('engrave', 'Laser engraving geometry (ENGRAVE)');
  outDoc.entities = result.allEntities.map((e) => ({ ...e, id: createId() }));
  outDoc.currentLayer = result.cutEntities.length > 0 ? 'CUT' : '0';
  return outDoc;
}

export function applyAiLaserToDocument(
  doc: CadDocument,
  result: AiLaserResult,
  /**
   * `placeBeside` (with `append`): the user added a file to a drawing that already has geometry, so it goes beside that
   * geometry instead of on top of it. Never set it when the existing entities belong to the same part (for example the
   * texts that Apply keeps on the drawing).
   */
  opts?: { scopeIds?: ReadonlySet<string> | null; append?: boolean; placeBeside?: boolean },
): CadDocument {
  // Deletion only: keep the current layer and do not add or thaw any output layers.
  if (!result.allEntities.length && result.stats.dustRemoved > 0) {
    if (opts?.append) return doc;
    const scope = opts?.scopeIds;
    return { ...doc, entities: doc.entities.filter(e => e.isoLinkId || (scope?.size && !scope.has(e.id))) };
  }
  const built = buildAiLaserDocument(result, doc.name);
  const existing = new Map(doc.layers.map((l) => [l.name, l]));
  // Keep the original Plot setting and any geometry left behind on that layer.
  // Only Apply needs alternate names. Laser files keep their standard role names.
  const destinations = new Map<string, string>();
  const layerByName = new Map(doc.layers.map(l => [l.name.toLowerCase(), l]));
  for (const l of built.layers) {
    // Check Plot case-insensitively, but keep the canonical role name for printable artwork.
    const prev = existing.get(l.name);
    if ((prev ?? layerByName.get(l.name.toLowerCase()))?.printable === false) {
      if (!built.entities.some(e => e.layer === l.name)) continue;
      for (let i = 1; ; i++) {
        const name = `${l.name}_${i}`;
        const candidate = layerByName.get(name.toLowerCase());
        if (candidate && (candidate.description !== l.description || candidate.printable === false ||
          !candidate.visible || candidate.frozen || candidate.locked)) continue;
        if (!candidate) existing.set(name, { ...l, name });
        destinations.set(l.name, candidate?.name ?? name);
        break;
      }
      continue;
    }
    if (!prev) {
      existing.set(l.name, l);
    } else if (!prev.visible || prev.frozen) {
      existing.set(l.name, { ...prev, visible: true, frozen: false });
    }
  }
  if (destinations.size) {
    for (const e of built.entities) e.layer = destinations.get(e.layer) ?? e.layer;
    built.currentLayer = destinations.get(built.currentLayer) ?? built.currentLayer;
  }
  // The drawing always keeps its own unit, so its sizes, dimension style, texts, grid and hatch scale still fit: the
  // laser output (built in mm) is scaled into that unit — also when Apply replaces everything (laserclean-rester-01).
  const keepDestUnits = doc.settings.units !== 'mm';
  const fromMm = keepDestUnits ? 1 / unitToMmFactor(doc.settings.units) : 1;
  const scaledBuilt =
    Math.abs(fromMm - 1) > 1e-9
      ? built.entities.map((e) => scaleEntity(e, fromMm, { x: 0, y: 0 }))
      : built.entities;
  const placed = opts?.append && opts.placeBeside ? placeBesideExisting(doc, scaledBuilt, 10 * fromMm) : scaledBuilt;
  const entities = opts?.append
    ? [...doc.entities, ...placed]
    : opts?.scopeIds && opts.scopeIds.size > 0
      ? [...doc.entities.filter((e) => e.isoLinkId || !opts.scopeIds!.has(e.id)), ...scaledBuilt]
      : doc.isoLinks?.length ? [...doc.entities.filter(e => e.isoLinkId), ...scaledBuilt] : scaledBuilt;
  return {
    ...doc,
    settings: { ...doc.settings, units: keepDestUnits ? doc.settings.units : 'mm' },
    layers: [...existing.values()],
    currentLayer: built.currentLayer,
    entities,
  };
}

/**
 * A prepared file added to a drawing that already has geometry goes to the right of it (bottoms aligned, a
 * small gap) instead of on top of it at the origin (UX test R1). An empty drawing keeps the file's position.
 */
function placeBesideExisting(doc: CadDocument, added: CadEntity[], gap: number): CadEntity[] {
  if (doc.entities.length === 0 || added.length === 0) return added;
  const box = (list: readonly CadEntity[]) => {
    let b: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const e of list) {
      const bb = entityBBox(e, doc);
      if (!Number.isFinite(bb.minX) || !Number.isFinite(bb.maxX) || bb.maxX < bb.minX) continue;
      b = b
        ? { minX: Math.min(b.minX, bb.minX), minY: Math.min(b.minY, bb.minY), maxX: Math.max(b.maxX, bb.maxX), maxY: Math.max(b.maxY, bb.maxY) }
        : { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    }
    return b;
  };
  const have = box(doc.entities.filter((e) => e.visible !== false));
  const add = box(added);
  if (!have || !add) return added;
  const overlaps = add.minX < have.maxX + gap && add.maxX > have.minX - gap && add.minY < have.maxY + gap && add.maxY > have.minY - gap;
  if (!overlaps) return added;
  const dx = have.maxX + Math.max(gap, (have.maxX - have.minX) * 0.05) - add.minX;
  const dy = have.minY - add.minY;
  return added.map((e) => translateEntity(e, dx, dy));
}

function dxfNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 1e6) / 1e6);
}

/** Write clean multi-layer DXF R12 (AC1009) with CUT (ACI 1), SCORE (ACI 5), ENGRAVE (ACI 3). */
export function writeAiLaserDxfR12(result: AiLaserResult): string {
  const out: string[] = [];
  const p = (code: number, val: string | number) => {
    out.push(String(code), String(val));
  };

  p(0, 'SECTION');
  p(2, 'HEADER');
  p(9, '$ACADVER');
  p(1, 'AC1009');
  p(9, '$MEASUREMENT');
  p(70, 1);
  p(9, '$LUNITS');
  p(70, 2);
  p(0, 'ENDSEC');

  // Layer table
  const usedRoles: Array<Exclude<AiLaserRole, 'ignore'>> = [];
  if (result.cutEntities.length > 0) usedRoles.push('cut');
  if (result.scoreEntities.length > 0) usedRoles.push('score');
  if (result.engraveEntities.length > 0) usedRoles.push('engrave');

  p(0, 'SECTION');
  p(2, 'TABLES');
  p(0, 'TABLE');
  p(2, 'LTYPE');
  p(70, 1);
  p(0, 'LTYPE');
  p(2, 'CONTINUOUS');
  p(70, 0);
  p(3, 'Solid line');
  p(72, 65);
  p(73, 0);
  p(40, 0);
  p(0, 'ENDTAB');

  p(0, 'TABLE');
  p(2, 'LAYER');
  p(70, usedRoles.length + 1);
  p(0, 'LAYER');
  p(2, '0');
  p(70, 0);
  p(62, 7);
  p(6, 'CONTINUOUS');
  for (const role of usedRoles) {
    const st = AI_LASER_LAYER_STYLES[role];
    p(0, 'LAYER');
    p(2, st.name);
    p(70, 0);
    p(62, st.aci);
    p(6, 'CONTINUOUS');
  }
  p(0, 'ENDTAB');
  p(0, 'ENDSEC');

  p(0, 'SECTION');
  p(2, 'ENTITIES');
  const writePolyline = (layer: string, aci: number, vertices: readonly PolylineVertex[], closed: boolean) => {
    if (vertices.length < 2) return;
    p(0, 'POLYLINE');
    p(8, layer);
    p(62, aci);
    p(66, 1);
    p(10, 0);
    p(20, 0);
    p(30, 0);
    p(70, closed ? 1 : 0);
    for (const v of vertices) {
      p(0, 'VERTEX');
      p(8, layer);
      p(10, dxfNum(v.x));
      p(20, dxfNum(v.y));
      p(30, 0);
      if (v.bulge && Math.abs(v.bulge) > 1e-7) p(42, dxfNum(v.bulge));
    }
    p(0, 'SEQEND');
    p(8, layer);
  };

  for (const e of result.allEntities) {
    const aci = e.colorAci ?? 7;
    if (e.type === 'line') {
      p(0, 'LINE');
      p(8, e.layer);
      p(62, aci);
      p(10, dxfNum(e.p1.x));
      p(20, dxfNum(e.p1.y));
      p(30, 0);
      p(11, dxfNum(e.p2.x));
      p(21, dxfNum(e.p2.y));
      p(31, 0);
    } else if (e.type === 'circle') {
      p(0, 'CIRCLE');
      p(8, e.layer);
      p(62, aci);
      p(10, dxfNum(e.center.x));
      p(20, dxfNum(e.center.y));
      p(30, 0);
      p(40, dxfNum(e.radius));
    } else if (e.type === 'arc') {
      const { s, sweep } = arcCcw(e);
      if (isArcFullCircle(e)) {
        p(0, 'CIRCLE');
        p(8, e.layer);
        p(62, aci);
        p(10, dxfNum(e.center.x));
        p(20, dxfNum(e.center.y));
        p(30, 0);
        p(40, dxfNum(e.radius));
      } else {
        const dxfDeg = (rad: number) => {
          const deg = Math.round(((((rad * 180) / Math.PI) % 360 + 360) % 360) * 1e6) / 1e6;
          return deg >= 360 ? '0' : String(deg);
        };
        p(0, 'ARC');
        p(8, e.layer);
        p(62, aci);
        p(10, dxfNum(e.center.x));
        p(20, dxfNum(e.center.y));
        p(30, 0);
        p(40, dxfNum(e.radius));
        p(50, dxfDeg(s));
        p(51, dxfDeg(s + sweep));
      }
    } else if (e.type === 'polyline') {
      writePolyline(e.layer, aci, e.vertices, Boolean(e.closed));
    } else {
      // Spline / Ellipse fallback in R12 -> triangle-inequality sampling/fitting budget within curveToleranceMm
      const tol = Math.max(0.005, result.options.curveToleranceMm);
      const sampled = sampleEntityPoints(e, Math.min(0.01, tol * 0.25));
      const fitted = fitSmoothArcsToPoints(sampled.pts, sampled.closed, tol * 0.75);
      if (fitted.circle) {
        p(0, 'CIRCLE');
        p(8, e.layer);
        p(62, aci);
        p(10, dxfNum(fitted.circle.center.x));
        p(20, dxfNum(fitted.circle.center.y));
        p(30, 0);
        p(40, dxfNum(fitted.circle.radius));
      } else {
        writePolyline(e.layer, aci, fitted.vertices, sampled.closed);
      }
    }
  }
  p(0, 'ENDSEC');
  p(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

export function writeAiLaserDxf(result: AiLaserResult, format: 'dxf-r12' | 'dxf-r2000', name = 'laser_ready'): string {
  if (format === 'dxf-r12') return writeAiLaserDxfR12(result);
  const outDoc = buildAiLaserDocument(result, name);
  return writeDxf(outDoc);
}

/** Write clean 1:1 mm physical-unit laser SVG with `<g id="ENGRAVE">`, `<g id="SCORE">`, `<g id="CUT">`. */
export function writeAiLaserSvg(result: AiLaserResult, name = 'laser_ready'): string {
  const bb = result.preview.outputBBox ?? result.preview.cutBBox ?? result.preview.bbox ?? { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const pad = 1;
  const w = Math.max(1, bb.maxX - bb.minX + pad * 2);
  const h = Math.max(1, bb.maxY - bb.minY + pad * 2);
  const minX = bb.minX - pad;
  const maxY = bb.maxY + pad;

  const renderGroup = (id: string, stroke: string, entities: readonly CadEntity[]): string => {
    if (entities.length === 0) return '';
    const paths = entities
      .map((e) => entityToPreviewD(e, Math.max(0.002, result.options.curveToleranceMm * 0.5)))
      .filter(Boolean)
      .map((d) => `    <path d="${d}" />`)
      .join('\n');
    return `  <g id="${id}" stroke="${stroke}" stroke-width="0.1" fill="none" stroke-linecap="round" stroke-linejoin="round">\n${paths}\n  </g>`;
  };

  const groups = [
    renderGroup('ENGRAVE', '#00aa00', result.engraveEntities),
    renderGroup('SCORE', '#0066ff', result.scoreEntities),
    renderGroup('CUT', '#ff0000', result.cutEntities),
  ]
    .filter(Boolean)
    .join('\n');

  const safeTitle = name.replace(/[<>&"']/g, '');
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtSvg(w)}mm" height="${fmtSvg(h)}mm" viewBox="0 0 ${fmtSvg(w)} ${fmtSvg(h)}">`,
    `  <title>${safeTitle} (Desk2D AI-to-Laser 1:1 mm)</title>`,
    `  <g transform="translate(${fmtSvg(-minX)}, ${fmtSvg(maxY)}) scale(1, -1)">`,
    groups,
    `  </g>`,
    `</svg>`,
    '',
  ].join('\n');
}

export function writeAiLaserOutput(
  result: AiLaserResult,
  baseName = 'laser_ready',
  formatOverride?: AiLaserOutputFormat,
): { bytes: Uint8Array; ext: '.dxf' | '.svg'; mimeType: string } {
  const enc = new TextEncoder();
  const fmt = formatOverride ?? result.options.outputFormat;
  if (fmt === 'svg') {
    return {
      bytes: enc.encode(writeAiLaserSvg(result, baseName)),
      ext: '.svg',
      mimeType: 'image/svg+xml',
    };
  }
  const text = writeAiLaserDxf(result, fmt, baseName);
  return {
    bytes: enc.encode(text),
    ext: '.dxf',
    mimeType: 'application/dxf',
  };
}
