import { chooseLinearFormat, linearFormats } from '@core/dimensionUnits';
import { prepareSplitTransfer, splitWarnings } from '@core/splitTransfer';
import { resolveSplitPair } from '@parametric/splitPair';
import { acceptsPaperHeight, validPaperHeight } from '@core/paperHeight';
import {
  angleBetweenPoints,
  arcEndpoints,
  arcSweepCCW,
  arcToBulge,
  blendControlPoints,
  booleanLoops2D,
  booleanLoopsWithCurves2D,
  BooleanOp,
  bulgeToArc,
  closestPointOnArc,
  dist,
  distPointToSegment,
  generateHelix2D,
  matBlockTransform,
  Point2D,
  polylineIsClosedLoop,
  PolylineVertex,
  polygonBooleanArea,
  compactExactLoops,
  fillLoopsArea,
  type ExactLoopArea,
  reversePolylineVertices,
  reverseSpline,
  sampleArc,
  polygonSignedArea,
  samplePolyline,
  simplifyPolylineDP,
  TWO_PI,
  unitDir,
} from '@geom/index';
import {
  addDimensionBreak,
  applyAnnotationScale,
  breakDimensionsAtCrossings,
  computeDimensionGeometry,
  type DimensionEntity,
  alignMultileaders,
  getActiveAnnotationScale,
  ArcTextEntity,
  SplineEntity,
  auditAndRecoverDocument,
  planAudit,
  breakEntityAtPoints,
  burstBlockInsert,
  CadDocument,
  CadEntity,
  changeTextCase,
  clipEntitiesToPolygon,
  resolveInsertEntities,
  clipImageEntity,
  clipXrefEntity,
  setImageClipOff,
  setXrefClipOff,
  ucsRotation,
  type UcsState,
  cloneEntity,
  cloneEntitySetWithRemap,
  createArcTextEntity,
  createId,
  defaultTextHeightForUnits,
  createJoggedRadiusDim,
  createQuickDimensions,
  computeSuperHatch,
  formatGapDistance,
  superHatchWorkEstimate,
  detectFillArea,
  insertFillInDrawOrder,
  fillAreaOfShape,
  groupSelectedFillAreas,
  matchLoopsToSources,
  normalizeFillLoops,
  describeFillLoops,
  ensureLayer,
  entityFillLoops,
  expandOperandEdgeCurves,
  reconstructRegionCurves,
  type RegionCurveSpan,
  type RegionSourceCurve,
  exactFillLoopTags,
  exactTagFromEntity,
  fillExactTags,
  fillTargetLayer,
  formatFillArea,
  formatSuperHatchSummary,
  hoverFillArea,
  makeSuperHatchItemBlock,
  registerSuperHatchBlocks,
  SuperHatchOptions,
  type SuperHatchStats,
  type CadUnit,
  DimensionalConstraintKind,
  entityDistanceToPoint,
  isEngravableText,
  textToEngravingStrokes,
  flattenDocument2D,
  flattenDocument2DWithStats,
  GeometricConstraintKind,
  BlockDefinition,
  GradientEntity,
  getLayer,
  getLayerMap,
  isEntityLocked,
  isEntityVisible,

  makeBaseProps,
  mmPerUnit,
  ParametricConstraint,
  pickBestEntity,
  PolylineEntity,
  REGION_CIRCLE_SEGMENTS,
  RegionEntity,
  resolveDynamicInsertEntities,
  selectEntitiesByFence,
  selectEntitiesByLasso,
  isTypedCommaModeActive,
  parseCadInput,
  parseCommandNumber,
  selectSimilarEntities,
  setDimensionInspection,
  spaceDimensionsEvenly,
  transformEntityByMatrix,
  sampleSplineEntity,
  upsertDimStyle,
} from '@core/index';
import {
  analyzeParametricDof,
  anchorsForConstraints,
  explainConstraintFailure,
  constraintKindName,
  dimensionTargetLabel,
  describeConstraint,
  entityTypeName,
  paramLang,
  planMinimalAutoConstraints,
  paramMsg,
  bindDimensionAssociations,
  closestEndpointIndex,
  closestPolylineEdgeIndices,
  entityConstraintPoints,
  deleteConstraintsForEntities,
  isEntityCompatibleForConstraint,
  measureDimensionInputValue,
  joinedAngleReference,
  pruneOrphanedConstraints,
  remapConstraintsAfterReverse,
  solveConstraints,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  closeCornerForCoincident,
  isWholeEntityFix,
  type InteractiveConstraintPickSpec,
  exactValueText,
  evalParamExpr,
  resolveParameters,
  dimensionValueMustBePositive,
  addRuleKeepingCorners,
  updateRuleKeepingCorners,
  polylineSegmentArc,
  pickCurveTarget,
  polylineSegmentRefs,
  redundantRuleFeedback,
  opensOutlineJoint,
} from '@parametric/index';
import type { ActiveCommandState, CommandActionResult, CommandPointMeta, CommandPreview } from './commandRunner';
import { lockedRefusalLine, splitLocked } from '@core/lockedLayers';
import { dimLayerNote, dimLayerOutcome } from '@core/annotationLayer';
import { annotationLayerFor, createDimInspectOptionsState, createQdimPlaceState, createVerbFirstPickState, qdimHasChain, unusableLayerMessage } from './annotatePlacement';
import { auditOutcome, cutPathCounts } from '../libs/laser/auditCutPaths';
import { historyCount, historyJoin, historyLine, historyLineCount, historyPart, type HistoryText } from '@core/historyMessage';
import { withInsertClip, withInsertClipOff } from '@core/blockClip';
import { startLayerDelete } from './layerDeleteCommand';
import { formatDrawingScale, parseDrawingScale, QUICK_DRAWING_SCALES } from '@core/drawingScale';
import { clipTargetLabel, createClipState } from './blockXrefCommands';
import { evaluateFieldText } from '@scripting/index';

/** Max radial chord deviation (sagitta) for polyline arcs in 2D Regions & Booleans: 0.005 mm (5 µm). */
const BOOLEAN_ARC_MAX_SAGITTA_MM = 0.005;
/** Hard upper bound per full circle so huge radii stay fast and bounded in vertex count. */
const BOOLEAN_ARC_MAX_FULL_SEGMENTS = 1024;

function sampleClosedPolylineForRegion(
  vertices: readonly PolylineVertex[],
  units: CadUnit,
  curvesOut?: RegionCurveSpan[],
): Point2D[] {
  const n = vertices.length;
  if (n < 2) return vertices.map((v) => ({ x: v.x, y: v.y }));
  const maxSagitta = BOOLEAN_ARC_MAX_SAGITTA_MM / mmPerUnit(units);
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) < 1e-9) {
      pts.push({ x: a.x, y: a.y });
      continue;
    }
    const arc = bulgeToArc(a, b, bulge);
    if (!arc) {
      pts.push({ x: a.x, y: a.y });
      continue;
    }
    const absSweep = arc.clockwise
      ? arcSweepCCW(arc.endAngle, arc.startAngle)
      : arcSweepCCW(arc.startAngle, arc.endAngle);
    const signedSweep = arc.clockwise ? -absSweep : absSweep;
    const minCircleSteps = Math.max(4, Math.ceil((absSweep / TWO_PI) * REGION_CIRCLE_SEGMENTS));
    let steps = minCircleSteps;
    if (arc.radius > maxSagitta && maxSagitta > 0) {
      const cosHalf = Math.max(-1, Math.min(1, 1 - maxSagitta / arc.radius));
      const maxDelta = 2 * Math.acos(cosHalf);
      if (maxDelta > 1e-9) {
        steps = Math.max(steps, Math.ceil(absSweep / maxDelta));
      }
    }
    const maxSteps = Math.max(minCircleSteps, Math.ceil((absSweep / TWO_PI) * BOOLEAN_ARC_MAX_FULL_SEGMENTS));
    steps = Math.min(steps, maxSteps);
    const startVertex = pts.length;
    pts.push({ x: a.x, y: a.y });
    for (let j = 1; j < steps; j++) {
      const ang = arc.startAngle + (signedSweep * j) / steps;
      pts.push({
        x: arc.center.x + arc.radius * Math.cos(ang),
        y: arc.center.y + arc.radius * Math.sin(ang),
      });
    }
    if (curvesOut) {
      curvesOut.push({
        kind: 'arc',
        loopIndex: 0,
        startVertex,
        edgeCount: steps,
        center: { x: arc.center.x, y: arc.center.y },
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        clockwise: Boolean(arc.clockwise),
      });
    }
  }
  return pts;
}

function entityToClosedLoopsWithCurves(
  ent: CadEntity,
  units: CadUnit = 'mm',
): { loops: Point2D[][]; curves?: RegionCurveSpan[] } | null {
  if (ent.type === 'polyline' && polylineIsClosedLoop(ent.vertices, ent.closed)) {
    const curves: RegionCurveSpan[] = [];
    const loop = sampleClosedPolylineForRegion(ent.vertices, units, curves);
    return loop.length >= 3 ? { loops: [loop], ...(curves.length > 0 ? { curves } : {}) } : null;
  }
  if (ent.type === 'circle') {
    const loop = sampleArc(
      { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
      undefined,
      REGION_CIRCLE_SEGMENTS,
    ).slice(0, -1);
    return {
      loops: [loop],
      curves: [{ kind: 'circle', loopIndex: 0, center: { x: ent.center.x, y: ent.center.y }, radius: ent.radius }],
    };
  }
  // Existing fills are never operands (a boolean must not consume the hatch instead of its outline).
  if (ent.type === 'hatch' || ent.type === 'gradient') return null;
  if (ent.type === 'region') {
    const loops = entityFillLoops(ent);
    return loops ? { loops, ...(ent.curves && ent.curves.length > 0 ? { curves: ent.curves } : {}) } : null;
  }
  const loops = entityFillLoops(ent);
  if (!loops) return null;
  if (ent.type === 'ellipse' && loops.length === 1) {
    return {
      loops,
      curves: [{ kind: 'ellipse', loopIndex: 0, center: { x: ent.center.x, y: ent.center.y }, rx: ent.rx, ry: ent.ry, rotation: ent.rotation }],
    };
  }
  if (ent.type === 'spline' && loops.length === 1) {
    return { loops, curves: [{ kind: 'smooth', loopIndex: 0 }] };
  }
  return { loops };
}

function entityToClosedLoops(ent: CadEntity, units: CadUnit = 'mm'): Point2D[][] | null {
  return entityToClosedLoopsWithCurves(ent, units)?.loops ?? null;
}

/** Exact-area tags of an operand's loops: its own curve (a closed polyline, circle, …) or a region's stored tags. */
function operandExactTags(ent: CadEntity, loops: readonly Point2D[][]): (ExactLoopArea | null)[] | undefined {
  if (ent.type === 'region') return ent.exactLoops;
  return loops.length === 1 ? compactExactLoops([exactTagFromEntity(loops[0], ent)]) : undefined;
}

function isRegionOperand(entity: CadEntity): boolean {
  return entity.type === 'circle' || entityToClosedLoops(entity) !== null;
}

// ---------------------------------------------------------------------------
// Regions & 2D Booleans: verb-first selection steps, "Keep originals", clear outcomes
// ---------------------------------------------------------------------------

const BOOLEAN_COMMANDS = new Set(['REGION', 'UNION', 'SUBTRACT', 'INTERSECT']);

const REGION_EXPLAINER = 'A region is a filled, closed 2D area (holes allowed) that you can UNION, SUBTRACT, INTERSECT and measure with AREA.';

function booleanOptions(keep: boolean) {
  return [
    { label: keep ? 'Done · Add result' : 'Done · Replace originals', keyword: 'DONE' },
    { label: `Keep originals: ${keep ? 'On' : 'Off'}`, keyword: 'KEEP' },
  ];
}

function originalsNote(keep: boolean, count: number): HistoryText {
  return keep
    ? historyCount(count, 'The original shape was kept.', 'The {count} original shapes were kept.')
    : historyCount(count,
      'The original shape was replaced (Ctrl+Z undoes; turn on "Keep originals" to keep it).',
      'The {count} original shapes were replaced (Ctrl+Z undoes; turn on "Keep originals" to keep them).');
}

/** The SuperHatch errors of computeSuperHatch as UI-language parts (the numbers stay as values). */
function superHatchErrorText(error: string): HistoryText {
  const about = /^Too many items \(about (\d+)\)\. Use a larger item or spacing \(limit (\d+)\)\.$/.exec(error);
  if (about) return historyPart('Too many items (about {count}). Use a larger item or spacing (limit {limit}).', { count: about[1], limit: about[2] });
  const more = /^Too many items \(more than (\d+)\)\. Use a larger item or spacing\.$/.exec(error);
  if (more) return historyPart('Too many items (more than {limit}). Use a larger item or spacing.', { limit: more[1] });
  return historyPart(error);
}

/** formatSuperHatchSummary in the UI language: "3 × Tile (2 whole + 1 cut) · area … · covered …". */
function superHatchSummaryText(stats: SuperHatchStats, units: CadUnit): HistoryText {
  const items = stats.perItem
    .filter((s) => s.whole + s.cut > 0)
    .map((s) => historyPart('{count} × {name} ({whole} whole + {cut} cut)', { count: s.whole + s.cut, name: s.name, whole: s.whole, cut: s.cut }));
  return historyPart('{items} · area {area} · covered {covered}', {
    items: items.length ? historyJoin(items) : historyPart('0 items'),
    area: formatFillArea(stats.fillArea, units),
    covered: formatFillArea(stats.coveredArea, units),
  });
}

function booleanSelectPrompt(name: string, count: number, mode: string | undefined, retain: boolean): string {
  const keep = retain ? 'this run keeps originals' : 'this run replaces originals';
  if (name === 'REGION') {
    return count === 0
      ? `REGION: Click closed shapes to make filled areas. Enter to confirm — ${keep}:`
      : `REGION (${count} picked): Click more shapes or press Enter to create regions — ${keep}:`;
  }
  if (name === 'SUBTRACT') {
    if (mode === 'PICK_BASE') return `SUBTRACT step 1 of 2: Click the shape to cut FROM — ${keep}:`;
    const cutters = Math.max(0, count - 1);
    return cutters === 0
      ? `SUBTRACT step 2 of 2: Click the shape(s) to remove from it (holes), Enter when done — ${keep}:`
      : `SUBTRACT step 2 of 2 (${cutters} to remove): Click more or press Enter to subtract — ${keep}:`;
  }
  const verb = name === 'UNION' ? 'combine into one' : 'keep only their overlap';
  return count < 2
    ? `${name}: Click ${count === 0 ? 'at least 2' : 'at least 1 more'} closed shape(s) to ${verb}, Enter when done — ${keep}:`
    : `${name} (${count} picked): Click more or press Enter to ${verb} — ${keep}:`;
}

function booleanSelectState(name: string, preIds: string[] = [], keep = false): ActiveCommandState {
  const pickBase = name === 'SUBTRACT' && preIds.length === 0;
  return {
    name,
    step: -1,
    mode: pickBase ? 'PICK_BASE' : 'SELECT',
    prompt: booleanSelectPrompt(name, preIds.length, pickBase ? 'PICK_BASE' : 'SELECT', keep),
    options: booleanOptions(keep),
    points: [],
    entityIds: preIds,
    keepBooleanSources: keep,
  };
}

/** Custom prompt for the shared verb-first SELECT step (keeps the step's own wording). */
export function v3SelectPrompt(state: ActiveCommandState, count: number): string | null {
  if (BOOLEAN_COMMANDS.has(state.name)) return booleanSelectPrompt(state.name, count, state.mode, Boolean(state.keepBooleanSources));
  if (state.name === 'SUPERHATCH') {
    return `SUPERHATCH (${count} picked): Click the objects that make up ONE item (e.g. a plant or a tile), Enter to use them:`;
  }
  return null;
}

function runRegion(doc: CadDocument, ids: readonly string[], keep: boolean): CommandActionResult {
  const created: RegionEntity[] = [];
  const rmIds = new Set<string>();
  const idSet = new Set(ids);
  for (const e of doc.entities) {
    if (!idSet.has(e.id) || isEntityLocked(e, doc) || e.type === 'region') continue;
    const extracted = entityToClosedLoopsWithCurves(e, doc.settings.units);
    if (!extracted) continue;
    rmIds.add(e.id);
    const exactLoops = operandExactTags(e, extracted.loops);
    created.push({
      ...makeBaseProps(doc), layer: e.layer, color: e.color, type: 'region', loops: extracted.loops, fillOpacity: 0.16,
      ...(exactLoops ? { exactLoops } : {}),
      ...(extracted.curves ? { curves: extracted.curves } : {}),
    });
  }
  if (created.length === 0) {
    return {
      nextState: booleanSelectState('REGION', [], keep),
      selection: new Set(),
      logs: ['REGION: None of the picked objects is a closed shape (closed polyline, circle, ellipse or closed spline). Click closed shapes, or Esc to cancel.'],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...(keep ? d.entities : d.entities.filter((e) => !rmIds.has(e.id))), ...created] }),
    pushUndo: true,
    selection: new Set(created.map((r) => r.id)),
    logs: [historyLineCount(created.length, 'REGION: Created 1 region. {explainer} {originals}', 'REGION: Created {count} regions. {explainer} {originals}', {
      explainer: historyPart(REGION_EXPLAINER),
      originals: originalsNote(keep, rmIds.size),
    })],
  };
}

function areaLabel(doc: CadDocument, area: number): HistoryText {
  // Regions keep polygon loops, including when a curved outline was sampled in an earlier command.
  return historyPart('area ≈{value} {units}² ({fill})', {
    value: Number(area.toPrecision(5)), units: doc.settings.units, fill: formatFillArea(area, doc.settings.units),
  });
}

function runBoolean(cmd: 'UNION' | 'SUBTRACT' | 'INTERSECT', doc: CadDocument, orderedIds: readonly string[], keep: boolean): CommandActionResult {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const loopEntities = orderedIds
    .map((id) => byId.get(id))
    .filter((e): e is CadEntity => !!e && !isEntityLocked(e, doc))
    .map((e) => {
      const extracted = entityToClosedLoopsWithCurves(e, doc.settings.units);
      return extracted ? { entity: e, loops: extracted.loops, curves: extracted.curves } : null;
    })
    .filter((x): x is { entity: CadEntity; loops: Point2D[][]; curves: RegionCurveSpan[] | undefined } => x !== null);
  if (loopEntities.length < 2) {
    const what =
      cmd === 'SUBTRACT'
        ? historyPart('a base shape and at least 1 shape to remove')
        : historyPart('at least 2 closed shapes (closed polylines, circles, ellipses or regions)');
    return {
      nextState: booleanSelectState(cmd, loopEntities.map((x) => x.entity.id), keep),
      logs: [historyLineCount(loopEntities.length,
        '{cmd}: Needs {what} — 1 usable shape picked so far. Click more, or Esc to cancel.',
        '{cmd}: Needs {what} — {count} usable shapes picked so far. Click more, or Esc to cancel.', { cmd, what })],
    };
  }
  const op: BooleanOp = cmd === 'UNION' ? 'union' : cmd === 'SUBTRACT' ? 'subtract' : 'intersect';
  const hasAnyCurves = loopEntities.some((x) => Boolean(x.curves && x.curves.length > 0));
  let resultLoops = loopEntities[0].loops;
  let resultCurves: RegionCurveSpan[] | undefined;
  if (hasAnyCurves) {
    const sourceTable: RegionSourceCurve[] = [];
    let curEdgeCurves = expandOperandEdgeCurves(loopEntities[0].loops, loopEntities[0].curves, sourceTable);
    for (let i = 1; i < loopEntities.length; i++) {
      const nextEdgeCurves = expandOperandEdgeCurves(loopEntities[i].loops, loopEntities[i].curves, sourceTable);
      const step = booleanLoopsWithCurves2D(resultLoops, curEdgeCurves, loopEntities[i].loops, nextEdgeCurves, op);
      resultLoops = step.loops;
      curEdgeCurves = step.edgeCurves;
    }
    resultCurves = reconstructRegionCurves(resultLoops, curEdgeCurves, sourceTable);
  } else {
    for (let i = 1; i < loopEntities.length; i++) {
      resultLoops = booleanLoops2D(resultLoops, loopEntities[i].loops, op);
    }
  }
  const baseArea = polygonBooleanArea(loopEntities[0].loops);
  if (resultLoops.length === 0) {
    if (cmd === 'INTERSECT') {
      return { nextState: null, logs: ['INTERSECT: The shapes do not overlap, so they have nothing in common. Nothing was changed.'], selection: new Set() };
    }
    if (cmd === 'SUBTRACT') {
      return {
        nextState: booleanSelectState('SUBTRACT', [], keep),
        logs: [
          'SUBTRACT: Nothing would be left — the first shape you picked (the one to cut FROM) lies completely inside the shapes you are removing. Wrong order? Pick the base shape first, then the holes. Subtract is ready to try again. Nothing was changed.',
        ],
        selection: new Set(),
      };
    }
    return { nextState: null, logs: [historyLine('{cmd}: The result is empty. Nothing was changed.', { cmd })], selection: new Set() };
  }
  // Result loops that are an operand's loop unchanged keep its exact area (area-polylinjebuer-01).
  const operandTags = loopEntities.flatMap((x) => operandExactTags(x.entity, x.loops) ?? []);
  const exactLoops = exactFillLoopTags(null, resultLoops, undefined, operandTags);
  const resultArea = exactLoops ? fillLoopsArea(resultLoops, exactLoops) : polygonBooleanArea(resultLoops);
  // "Nothing cut away" only when no cutter overlaps the base at all (a relative area test would refuse a
  // Ø10 mm bolt hole in a 10 m slab).
  if (
    cmd === 'SUBTRACT' &&
    loopEntities.slice(1).every((c) => polygonBooleanArea(booleanLoops2D(loopEntities[0].loops, c.loops, 'intersect')) <= 1e-12 * Math.max(1, baseArea))
  ) {
    return {
      nextState: null,
      logs: ['SUBTRACT: The shapes to remove do not overlap the first shape, so nothing was cut away. Nothing was changed.'],
      selection: new Set(),
    };
  }
  const rmIds = new Set(loopEntities.map((x) => x.entity.id));
  const reg: RegionEntity = {
    ...makeBaseProps(doc),
    layer: loopEntities[0].entity.layer,
    color: loopEntities[0].entity.color,
    type: 'region',
    loops: resultLoops,
    fillOpacity: 0.18,
    ...(exactLoops ? { exactLoops } : {}),
    ...(resultCurves ? { curves: resultCurves } : {}),
  };
  // Boolean output: CCW outer loops (positive area) each followed by their CW holes.
  const pieces = resultLoops.filter((l) => polygonSignedArea(l) > 0).length;
  const pieceNote = pieces > 1 ? historyPart(' The result has {count} separate pieces in one region.', { count: pieces }) : '';
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...(keep ? d.entities : d.entities.filter((e) => !rmIds.has(e.id))), reg] }),
    pushUndo: true,
    selection: new Set([reg.id]),
    logs: [
      historyLine('{cmd}: Boolean {op} succeeded ({loops}, {area}).{pieces} {originals}', {
        cmd,
        op: historyPart(op),
        loops: historyCount(resultLoops.length, '1 loop', '{count} loops'),
        area: areaLabel(doc, resultArea),
        pieces: pieceNote,
        originals: originalsNote(keep, rmIds.size),
      }),
    ],
  };
}

const splineEnds = new WeakMap<CadEntity, { p0: Point2D; t0: Point2D; p1: Point2D; t1: Point2D } | null>();

/**
 * End points and outward end directions of an open spline, exact where the definition gives them:
 * a fit-point spline (centripetal Catmull-Rom with reflected end points) leaves along the chord to the
 * next distinct fit point, a clamped CV spline along its first distinct control leg (however short).
 * An unclamped CV spline (imported knots) does not start on a vertex: its ends come from dense samples
 * (second-order end estimate, chord fallback where the end slope is zero).
 */
function splineEndsOf(ent: SplineEntity): { p0: Point2D; t0: Point2D; p1: Point2D; t1: Point2D } | null {
  const pts = ent.points;
  const n = pts.length;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) {
    x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
  }
  const eps = Math.max(1e-12, Math.hypot(x1 - x0, y1 - y0) * 1e-12);
  const leg = (list: readonly Point2D[], from: number, step: number): Point2D | null => {
    for (let i = from + step; i >= 0 && i < list.length; i += step) if (dist(list[i], list[from]) > eps) return unitDir(list[i], list[from]);
    return null;
  };
  const deg = Math.max(1, Math.min(Math.round(ent.degree ?? 3), n - 1));
  const k = ent.knots?.slice(0, n + deg + 1); // the sampler uses only the first n + p + 1 knots
  const clamped =
    ent.mode !== 'cv' ||
    !k ||
    k.length < n + deg + 1 ||
    (k.slice(0, deg + 1).every((v: number) => Math.abs(v - k[0]) < 1e-12) && k.slice(k.length - deg - 1).every((v: number) => Math.abs(v - k[k.length - 1]) < 1e-12));
  if (clamped) {
    const t0 = leg(pts, 0, 1);
    const t1 = leg(pts, n - 1, -1);
    return t0 && t1 ? { p0: pts[0], t0, p1: pts[n - 1], t1 } : null;
  }
  const s = sampleSplineEntity(ent, Math.max(16, Math.min(256, Math.floor(65536 / Math.max(1, n)))));
  if (s.length < 2) return null;
  // Second-order end estimate (3·p0 − 4·p1 + p2, exact to O(h³)); where the end slope is zero it
  // shrinks below the chord and the chord to the first distinct sample is the better direction.
  const end = (from: number, step: number): Point2D | null => {
    const a = s[from];
    const b = s[from + step];
    const c = s[from + 2 * step];
    if (b && c) {
      const v = { x: 3 * a.x - 4 * b.x + c.x, y: 3 * a.y - 4 * b.y + c.y };
      const len = Math.hypot(v.x, v.y);
      if (len > eps && len >= 0.5 * dist(a, b)) return { x: v.x / len, y: v.y / len };
    }
    return leg(s, from, step);
  };
  const t0 = end(0, 1);
  const t1 = end(s.length - 1, -1);
  return t0 && t1 ? { p0: s[0], t0, p1: s[s.length - 1], t1 } : null;
}

function getEndpointAndTangent(ent: CadEntity, nearPt: Point2D): { point: Point2D; tangent: Point2D } | null {
  if (ent.type === 'line') {
    const d1 = dist(nearPt, ent.p1);
    const d2 = dist(nearPt, ent.p2);
    if (d1 <= d2) return { point: ent.p1, tangent: unitDir(ent.p2, ent.p1) };
    return { point: ent.p2, tangent: unitDir(ent.p1, ent.p2) };
  }
  if (ent.type === 'polyline' && !ent.closed && ent.vertices.length >= 2) {
    // The real end direction, also for an arc segment (bulge = tan(θ/4)): the arc leaves its start along
    // the chord turned by −θ/2 and arrives along the chord turned by +θ/2.
    const vs = ent.vertices;
    const turn = (v: Point2D, a: number) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });
    const v0 = vs[0];
    const vN = vs[vs.length - 1];
    if (dist(nearPt, v0) <= dist(nearPt, vN)) {
      const th = 4 * Math.atan(v0.bulge ?? 0);
      const travel = turn(unitDir(v0, vs[1]), -th / 2);
      return { point: { x: v0.x, y: v0.y }, tangent: { x: -travel.x, y: -travel.y } };
    }
    const prev = vs[vs.length - 2];
    const th = 4 * Math.atan(prev.bulge ?? 0);
    return { point: { x: vN.x, y: vN.y }, tangent: turn(unitDir(prev, vN), th / 2) };
  }
  if (ent.type === 'spline' && !ent.closed && ent.points.length >= 2) {
    // Cached per spline: the BLEND preview asks for it on every mouse move.
    let ends = splineEnds.get(ent);
    if (ends === undefined) {
      ends = splineEndsOf(ent); // null (all points coincide) is cached too
      splineEnds.set(ent, ends);
    }
    if (!ends) return null;
    if (dist(nearPt, ends.p0) <= dist(nearPt, ends.p1)) return { point: { ...ends.p0 }, tangent: ends.t0 };
    return { point: { ...ends.p1 }, tangent: ends.t1 };
  }
  if (ent.type === 'arc') {
    const pStart = {
      x: ent.center.x + ent.radius * Math.cos(ent.startAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.startAngle),
    };
    const pEnd = {
      x: ent.center.x + ent.radius * Math.cos(ent.endAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.endAngle),
    };
    // A reversed (clockwise) arc runs the other way round: its outward end directions flip.
    const k = ent.clockwise ? -1 : 1;
    if (dist(nearPt, pStart) <= dist(nearPt, pEnd)) {
      return {
        point: pStart,
        tangent: { x: k * Math.sin(ent.startAngle), y: -k * Math.cos(ent.startAngle) },
      };
    }
    return {
      point: pEnd,
      tangent: { x: -k * Math.sin(ent.endAngle), y: k * Math.cos(ent.endAngle) },
    };
  }
  return null;
}

const DIRECT_GEOM_CONSTRAINTS: Record<
  string,
  { kind: GeometricConstraintKind; arity: 1 | 2 | 3; label: string }
> = {
  GCHORIZONTAL: { kind: 'horizontal', arity: 1, label: 'Horizontal' },
  GCVERTICAL: { kind: 'vertical', arity: 1, label: 'Vertical' },
  GCFIX: { kind: 'fix', arity: 1, label: 'Fix' },
  GCCOINCIDENT: { kind: 'coincident', arity: 2, label: 'Coincident' },
  GCPARALLEL: { kind: 'parallel', arity: 2, label: 'Parallel' },
  GCPERPENDICULAR: { kind: 'perpendicular', arity: 2, label: 'Perpendicular' },
  GCTANGENT: { kind: 'tangent', arity: 2, label: 'Tangent' },
  GCCONCENTRIC: { kind: 'concentric', arity: 2, label: 'Concentric' },
  GCEQUAL: { kind: 'equal', arity: 2, label: 'Equal' },
  GCCOLLINEAR: { kind: 'collinear', arity: 2, label: 'Collinear' },
  GCSMOOTH: { kind: 'smooth', arity: 2, label: 'Smooth' },
  GCSYMMETRIC: { kind: 'symmetric', arity: 3, label: 'Symmetric' },
};

const DIRECT_DIM_CONSTRAINTS: Record<
  string,
  { kind: DimensionalConstraintKind; label: string; allowTwo: boolean }
> = {
  DCDISTANCE: { kind: 'distance', label: 'Distance', allowTwo: true },
  DCHORIZ: { kind: 'horizontalDist', label: 'Horiz Dist', allowTwo: true },
  DCVERT: { kind: 'verticalDist', label: 'Vert Dist', allowTwo: true },
  DCRADIUS: { kind: 'radius', label: 'Radius', allowTwo: false },
  DCDIAMETER: { kind: 'diameter', label: 'Diameter', allowTwo: false },
  DCANGLE: { kind: 'angle', label: 'Angle', allowTwo: true },
};

export const DIRECT_GEOM_CONSTRAINT_NAMES = new Set(Object.keys(DIRECT_GEOM_CONSTRAINTS));
export const DIRECT_DIM_CONSTRAINT_NAMES = new Set(Object.keys(DIRECT_DIM_CONSTRAINTS));

function applyAutoConstraintsFast(
  baseDoc: CadDocument,
  candidates: readonly ParametricConstraint[],
): { doc: CadDocument; acceptedCount: number; skippedByBudget: number } {
  const baseConstraints = baseDoc.constraints ?? [];
  const entityMap = new Map<string, CadEntity>();
  for (const e of baseDoc.entities) entityMap.set(e.id, e);

  const candidateEntityIds = new Set<string>();
  for (const c of candidates) {
    for (const id of c.entityIds) candidateEntityIds.add(id);
  }
  if (candidateEntityIds.size === 0) return { doc: baseDoc, acceptedCount: 0, skippedByBudget: 0 };

  // 1. Identify pre-existing broken constraint components ONLY among base components touched by `candidates`!
  //    Single-pass Union-Find over `baseConstraints` in O(C_base) so unrelated components (e.g. 10,000 fixed lines)
  //    are never extracted or solved when only 2 free lines are selected!
  const brokenBaseEntityIds = new Set<string>();
  const baseParent = new Map<string, string>();
  const baseFind = (x: string): string => {
    let r = x;
    while (baseParent.has(r) && baseParent.get(r) !== r) r = baseParent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const nxt = baseParent.get(cur)!;
      baseParent.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const baseUnion = (a: string, b: string) => {
    const ra = baseFind(a);
    const rb = baseFind(b);
    if (ra !== rb) baseParent.set(ra, rb);
  };
  if (baseConstraints.length > 0) {
    for (const c of baseConstraints) {
      if (c.entityIds.length === 0) continue;
      const first = c.entityIds[0];
      if (!baseParent.has(first)) baseParent.set(first, first);
      for (let i = 1; i < c.entityIds.length; i++) {
        const id = c.entityIds[i];
        if (!baseParent.has(id)) baseParent.set(id, id);
        baseUnion(first, id);
      }
    }
    const touchedBaseRoots = new Set<string>();
    for (const id of candidateEntityIds) {
      if (baseParent.has(id)) touchedBaseRoots.add(baseFind(id));
    }
    if (touchedBaseRoots.size > 0) {
      const baseCompCons = new Map<string, ParametricConstraint[]>();
      const baseCompEntIds = new Map<string, Set<string>>();
      for (const c of baseConstraints) {
        if (c.entityIds.length === 0) continue;
        const root = baseFind(c.entityIds[0]);
        if (!touchedBaseRoots.has(root)) continue;
        let cArr = baseCompCons.get(root);
        if (!cArr) {
          cArr = [];
          baseCompCons.set(root, cArr);
        }
        cArr.push(c);
        let eSet = baseCompEntIds.get(root);
        if (!eSet) {
          eSet = new Set<string>();
          baseCompEntIds.set(root, eSet);
        }
        for (const id of c.entityIds) eSet.add(id);
      }
      for (const [root, compCons] of baseCompCons.entries()) {
        const compEntIdSet = baseCompEntIds.get(root)!;
        const compEnts: CadEntity[] = [];
        for (const id of compEntIdSet) {
          const ent = entityMap.get(id);
          if (ent) compEnts.push(ent);
        }
        const baseSolved = solveConstraintsSafe({ ...baseDoc, entities: compEnts, constraints: compCons });
        if (baseSolved.rolledBack) {
          for (const id of compEntIdSet) brokenBaseEntityIds.add(id);
        }
      }
    }
  }

  // 2. Identify fixed/locked entities (matching solver.ts: ANY `fix` constraint locks the entity, even if indexed!),
  //    all entities participating in any existing base constraint, and existing single-entity base constraints.
  const fixedIds = new Set<string>();
  const baseConstrainedIds = new Set<string>();
  const baseSingleByEnt = new Map<string, ParametricConstraint[]>();
  for (const c of baseConstraints) {
    if (isWholeEntityFix(c)) {
      for (const id of c.entityIds) fixedIds.add(id);
    }
    for (const id of c.entityIds) baseConstrainedIds.add(id);
    if (c.entityIds.length === 1 && candidateEntityIds.has(c.entityIds[0])) {
      const eid = c.entityIds[0];
      const arr = baseSingleByEnt.get(eid);
      if (arr) arr.push(c);
      else baseSingleByEnt.set(eid, [c]);
    }
  }
  for (const id of candidateEntityIds) {
    const ent = entityMap.get(id);
    if (ent && isEntityLocked(ent, baseDoc)) {
      fixedIds.add(id);
      baseConstrainedIds.add(id);
    }
  }

  // 16 iterations lets balanced Gauss-Seidel (0.5 step) converge mixed (fixed, free) coincidences in ~4 iters,
  // while fixed-only / fixed-to-fixed unsatisfiable checks still exit immediately on iter 0!
  const isMiniSatisfied = (ents: CadEntity[], cons: ParametricConstraint[]): boolean => {
    const mini = solveConstraints({ ...baseDoc, entities: ents, constraints: cons }, 16, 1e-6, {
      skipAssociativeSync: true,
    });
    return mini.converged && Number.isFinite(mini.maxError);
  };

  // Pre-filter candidates touching broken base components, unsatisfiable fixed/locked entities,
  // or conflicting existing single-entity base constraints (e.g. verticalDist=9e-6 vs horizontal) in O(1) each!
  const filteredCandidates: ParametricConstraint[] = [];
  for (const c of candidates) {
    if (c.entityIds.length === 0) continue;
    if (brokenBaseEntityIds.size > 0 && c.entityIds.some((id) => brokenBaseEntityIds.has(id))) continue;
    if (c.entityIds.length === 1) {
      const eid = c.entityIds[0];
      const existingSingle = baseSingleByEnt.get(eid);
      if (fixedIds.has(eid) || (existingSingle && existingSingle.length > 0)) {
        const ent = entityMap.get(eid);
        if (!ent) continue;
        const miniCons: ParametricConstraint[] = [];
        if (fixedIds.has(eid)) {
          miniCons.push({ id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [eid] });
        }
        if (existingSingle) {
          for (const ec of existingSingle) miniCons.push(ec);
        }
        miniCons.push(c);
        if (!isMiniSatisfied([ent], miniCons)) continue;
      }
    } else if (c.entityIds.length === 2 && fixedIds.has(c.entityIds[0]) && fixedIds.has(c.entityIds[1])) {
      const e1 = entityMap.get(c.entityIds[0]);
      const e2 = entityMap.get(c.entityIds[1]);
      if (
        !e1 ||
        !e2 ||
        !isMiniSatisfied(
          [e1, e2],
          [
            { id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [e1.id] },
            { id: '_fx1', category: 'geometric', kind: 'fix', entityIds: [e2.id] },
            c,
          ],
        )
      ) {
        continue;
      }
    }
    filteredCandidates.push(c);
  }
  if (filteredCandidates.length === 0) return { doc: baseDoc, acceptedCount: 0, skippedByBudget: 0 };

  // 3. Group surviving candidates into connected components over (existing ∪ filteredCandidates) via Union-Find.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const nxt = parent.get(cur)!;
      parent.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const linkConstraint = (c: ParametricConstraint) => {
    if (c.entityIds.length === 0) return;
    const first = c.entityIds[0];
    if (!parent.has(first)) parent.set(first, first);
    for (let i = 1; i < c.entityIds.length; i++) {
      const id = c.entityIds[i];
      if (!parent.has(id)) parent.set(id, id);
      union(first, id);
    }
  };
  for (const c of baseConstraints) linkConstraint(c);
  for (const c of filteredCandidates) linkConstraint(c);

  const groups = new Map<string, { entityIds: Set<string>; candidates: ParametricConstraint[] }>();
  for (const c of filteredCandidates) {
    const root = find(c.entityIds[0]);
    let g = groups.get(root);
    if (!g) {
      g = { entityIds: new Set<string>(), candidates: [] };
      groups.set(root, g);
    }
    g.candidates.push(c);
    for (const id of c.entityIds) g.entityIds.add(id);
  }

  // Stack-safe array append helper (avoids `push(...batch)` RangeError on >100k constraints!).
  const appendAll = <T>(dst: T[], src: readonly T[]): void => {
    for (let i = 0; i < src.length; i++) dst.push(src[i]);
  };

  // Binary-split batch validation on an isolated component sub-document with bounded solve budget.
  const MAX_BATCH_SOLVES = 48;
  const validateBatch = (
    subDoc: CadDocument,
    batch: readonly ParametricConstraint[],
    acceptedOut: ParametricConstraint[],
    budget: { solves: number; skipped: number },
  ): CadDocument => {
    if (batch.length === 0) return subDoc;
    if (budget.solves >= MAX_BATCH_SOLVES) {
      budget.skipped += batch.length;
      return subDoc;
    }
    budget.solves++;
    const nextCons = (subDoc.constraints ?? []).slice();
    appendAll(nextCons, batch);
    const trial: CadDocument = { ...subDoc, constraints: nextCons };
    const solved = solveConstraintsSafe(trial);
    if (!solved.rolledBack) {
      appendAll(acceptedOut, batch);
      return solved.doc;
    }
    if (batch.length === 1) return subDoc;
    if (budget.solves >= MAX_BATCH_SOLVES) {
      budget.skipped += batch.length;
      return subDoc;
    }
    const mid = Math.floor(batch.length / 2);
    const afterLeft = validateBatch(subDoc, batch.slice(0, mid), acceptedOut, budget);
    return validateBatch(afterLeft, batch.slice(mid), acceptedOut, budget);
  };

  // Single-pass partitioning of base constraints into ONLY the active candidate groups in O(C_base)
  // (avoids O(G * (E + C_base)) per-group adjacency rebuilds when many disjoint candidate groups exist!).
  const groupBaseCons = new Map<string, ParametricConstraint[]>();
  const groupAllEntIds = new Map<string, Set<string>>();
  for (const [root, g] of groups.entries()) {
    groupAllEntIds.set(root, new Set<string>(g.entityIds));
  }
  for (const c of baseConstraints) {
    if (c.entityIds.length === 0) continue;
    const root = find(c.entityIds[0]);
    const eSet = groupAllEntIds.get(root);
    if (!eSet) continue;
    let cArr = groupBaseCons.get(root);
    if (!cArr) {
      cArr = [];
      groupBaseCons.set(root, cArr);
    }
    cArr.push(c);
    for (const id of c.entityIds) eSet.add(id);
  }

  const finalSolvedById = new Map<string, CadEntity>();
  const allAccepted: ParametricConstraint[] = [];
  let skippedByBudget = 0;

  for (const [root, g] of groups.entries()) {
    const compEntIds = groupAllEntIds.get(root)!;
    const subEntities: CadEntity[] = [];
    for (const id of compEntIds) {
      const ent = entityMap.get(id);
      if (ent) subEntities.push(ent);
    }
    const acceptedInGroup: ParametricConstraint[] = [];
    const cleanSingle: ParametricConstraint[] = [];
    const mixedSingle: ParametricConstraint[] = [];
    const cleanMulti: ParametricConstraint[] = [];
    const mixedMultiRaw: ParametricConstraint[] = [];
    for (const c of g.candidates) {
      const touchesBase = c.entityIds.some((id) => baseConstrainedIds.has(id));
      if (c.entityIds.length <= 1) {
        if (touchesBase) mixedSingle.push(c);
        else cleanSingle.push(c);
      } else {
        if (touchesBase) mixedMultiRaw.push(c);
        else cleanMulti.push(c);
      }
    }

    const budget = { solves: 0, skipped: 0 };
    // Validate clean free entities (single then pairs) on a clean-only sub-doc FIRST, and base-constrained
    // single candidates on a base-only sub-doc (disjoint until mixedMulti!), so failing base-constrained
    // solves never re-evaluate O(N_free^2) clean parallel pairs!
    const cleanEntities: CadEntity[] = [];
    const baseEntities: CadEntity[] = [];
    for (const ent of subEntities) {
      if (baseConstrainedIds.has(ent.id)) baseEntities.push(ent);
      else cleanEntities.push(ent);
    }
    let cleanSubDoc: CadDocument = { ...baseDoc, entities: cleanEntities, constraints: [] };
    cleanSubDoc = validateBatch(cleanSubDoc, cleanSingle, acceptedInGroup, budget);
    cleanSubDoc = validateBatch(cleanSubDoc, cleanMulti, acceptedInGroup, budget);

    let mixedBaseDoc: CadDocument = { ...baseDoc, entities: baseEntities, constraints: groupBaseCons.get(root) ?? [] };
    mixedBaseDoc = validateBatch(mixedBaseDoc, mixedSingle, acceptedInGroup, budget);

    const mergedSubEntities = cleanSubDoc.entities.concat(mixedBaseDoc.entities);
    const mergedSubCons = (mixedBaseDoc.constraints ?? []).slice();
    appendAll(mergedSubCons, cleanSubDoc.constraints ?? []);
    let subDoc: CadDocument = { ...baseDoc, entities: mergedSubEntities, constraints: mergedSubCons };

    // Pre-filter pair candidates touching fixed/locked entities or entities with existing single-entity
    // constraints (e.g. verticalDist=9e-6) against already-accepted single-entity constraints — skip if budget spent!
    let survivingMixedMulti = mixedMultiRaw;
    if (
      mixedMultiRaw.length > 0 &&
      budget.solves < MAX_BATCH_SOLVES &&
      (fixedIds.size > 0 || baseSingleByEnt.size > 0)
    ) {
      const subEntMap = new Map<string, CadEntity>();
      for (const e of subDoc.entities) subEntMap.set(e.id, e);
      const singleByEnt = new Map<string, ParametricConstraint[]>();
      for (const c of subDoc.constraints ?? []) {
        if (c.entityIds.length === 1) {
          const eid = c.entityIds[0];
          const arr = singleByEnt.get(eid);
          if (arr) arr.push(c);
          else singleByEnt.set(eid, [c]);
        }
      }
      survivingMixedMulti = [];
      for (const c of mixedMultiRaw) {
        if (c.entityIds.length === 2) {
          const id0 = c.entityIds[0];
          const id1 = c.entityIds[1];
          const f0 = fixedIds.has(id0);
          const f1 = fixedIds.has(id1);
          const hasBaseSingle0 = baseSingleByEnt.has(id0);
          const hasBaseSingle1 = baseSingleByEnt.has(id1);
          if (f0 !== f1 || hasBaseSingle0 || hasBaseSingle1) {
            const e0 = subEntMap.get(id0);
            const e1 = subEntMap.get(id1);
            if (!e0 || !e1) continue;
            const miniCons: ParametricConstraint[] = [];
            if (f0) miniCons.push({ id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [id0] });
            if (f1) miniCons.push({ id: '_fx1', category: 'geometric', kind: 'fix', entityIds: [id1] });
            const s0 = singleByEnt.get(id0);
            if (s0) for (const sc of s0) miniCons.push(sc);
            const s1 = singleByEnt.get(id1);
            if (s1) for (const sc of s1) miniCons.push(sc);
            miniCons.push(c);
            if (!isMiniSatisfied([e0, e1], miniCons)) continue;
          }
        }
        survivingMixedMulti.push(c);
      }
    }

    subDoc = validateBatch(subDoc, survivingMixedMulti, acceptedInGroup, budget);
    skippedByBudget += budget.skipped;

    if (acceptedInGroup.length > 0) {
      for (const e of subDoc.entities) finalSolvedById.set(e.id, e);
      appendAll(allAccepted, acceptedInGroup);
    }
  }

  if (allAccepted.length === 0) {
    return { doc: baseDoc, acceptedCount: 0, skippedByBudget };
  }
  const mergedConstraints = baseConstraints.slice();
  appendAll(mergedConstraints, allAccepted);
  return {
    doc: {
      ...baseDoc,
      entities: baseDoc.entities.map((e) => finalSolvedById.get(e.id) ?? e),
      constraints: mergedConstraints,
    },
    acceptedCount: allAccepted.length,
    skippedByBudget,
  };
}

function applyDirectConstraintPatch(
  originalDoc: CadDocument,
  inputConstraints: readonly ParametricConstraint[],
): { doc: CadDocument; warning?: string; rolledBack: boolean; redundant?: boolean; removableIds?: string[] } {
  const newIds = new Set(inputConstraints.map((c) => c.id));
  let doc = originalDoc;
  // Work on a copy: the same array is replayed by docPatch, so it must not be changed here.
  const constraintsToAdd: ParametricConstraint[] = [];
  for (const c of inputConstraints) {
    const closed = closeCornerForCoincident(doc, c);
    doc = closed.doc;
    constraintsToAdd.push(closed.constraint);
  }
  const withCon: CadDocument = {
    ...doc,
    constraints: [...(doc.constraints ?? []), ...constraintsToAdd],
    settings: { ...doc.settings, showConstraints: true },
  };
  const dof = analyzeParametricDof(withCon);
  const nonRedundant = constraintsToAdd.filter((c) => !dof.redundantConstraintIds.includes(c.id));
  if (nonRedundant.length === 0 && newIds.size > 0) {
    return { doc: originalDoc, warning: redundantRuleFeedback(originalDoc, inputConstraints[0]).message, rolledBack: true, redundant: true };
  }
  const cleanDoc: CadDocument =
    nonRedundant.length === constraintsToAdd.length
      ? withCon
      : { ...doc, constraints: [...(doc.constraints ?? []), ...nonRedundant], settings: { ...doc.settings, showConstraints: true } };
  const scopeEntityIds = new Set(nonRedundant.flatMap((c) => c.entityIds));
  const solved = solveConstraintsSafe(
    cleanDoc,
    scopeEntityIds.size > 0
      ? { scopeEntityIds, minimalChange: anchorsForConstraints(nonRedundant, cleanDoc.entities) }
      : undefined,
  );
  if (solved.rolledBack) {
    const why = explainConstraintFailure(cleanDoc, nonRedundant.map((c) => c.id));
    return { doc: originalDoc, warning: why.message, rolledBack: true, removableIds: why.removableIds };
  }
  return { doc: solved.doc, rolledBack: false };
}

/**
 * One new dimensional rule (DC commands) with the sketch-dimension corner plan (`addRuleKeepingCorners`); the
 * constraint badges are switched on as for every other direct constraint.
 */
function applyDimensionalKeepingCorners(
  doc: CadDocument,
  c: ParametricConstraint,
): { ok: true; doc: CadDocument; note?: string } | { ok: false; reason: string; message: string; removableIds?: string[] } {
  const res = addRuleKeepingCorners(doc, c);
  if (!res.ok) return res.reason === 'redundant' ? { ...res, message: paramMsg('redundantSkip') } : res;
  return { ...res, doc: { ...res.doc, settings: { ...res.doc.settings, showConstraints: true } } };
}

function delConstraintPickState(total: number, entityIds: string[] = [], affected = 0): ActiveCommandState {
  const da = paramLang() === 'da';
  return {
    name: 'DELCONSTRAINT',
    step: 0,
    mode: 'PICK',
    prompt:
      entityIds.length > 0
        ? paramMsg('delPickedPrompt', { m: entityIds.length, n: affected })
        : paramMsg('delPrompt', { n: total }),
    options: [
      ...(entityIds.length > 0 ? [{ label: da ? 'Fjern bindinger' : 'Remove constraints', keyword: 'DONE' }] : []),
      { label: da ? `Alle ${total}…` : `All ${total}…`, keyword: 'ALL' },
      { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
    ],
    points: [],
    entityIds,
  };
}

/** Pending one-click conflict remedy (remove the blocking existing constraint and apply). */
interface ConflictPending {
  cmd: string;
  removeId: string;
  /** Direct GC / DC constraints to apply after removing the blocking one. */
  constraints?: ParametricConstraint[];
  /** Builder canvas-pick path (CONSTRAIN_PICK): re-run the safe apply with the blocking rule removed. */
  spec?: InteractiveConstraintPickSpec;
  entityIds?: string[];
  /** Editing an existing dimension (badge value): apply this patch to that constraint (null = clear the key). */
  update?: { id: string; patch: Record<string, unknown> };
  /** The constraints when the fix was offered; if they changed since, the offer is stale and is not applied. */
  stamp?: string;
  /** DC value step: "Change value" (or typing a new value) returns here. */
  back?: ActiveCommandState;
  /** Repeating commands continue here after Remove & apply / Cancel. */
  next?: ActiveCommandState;
}

/** Cheap fingerprint of the constraint list (ids + values) to detect a stale conflict offer. */
function constraintsStamp(doc: CadDocument): string {
  return (doc.constraints ?? []).map((c) => `${c.id}:${c.expression ?? ''}:${c.targetValue ?? ''}:${c.parameterName ?? ''}`).join('|');
}

/**
 * One-click conflict remedy shared by every constraint entry point: offers "Remove <blocking rule> & apply",
 * "Change value" (dimensions) and Cancel. Returns null when there is no single removable rule to offer.
 */
export function conflictResolveState(
  cmdName: string,
  doc: CadDocument,
  payload: {
    constraints?: ParametricConstraint[];
    spec?: InteractiveConstraintPickSpec;
    entityIds?: string[];
    update?: { id: string; patch: Record<string, unknown> };
  },
  removableIds: readonly string[] | undefined,
  opts: { back?: ActiveCommandState; next?: ActiveCommandState } = {},
): ActiveCommandState | null {
  const removeId = removableIds?.[0];
  const blocking = removeId ? (doc.constraints ?? []).find((c) => c.id === removeId) : undefined;
  if (!blocking || !removeId) return null;
  const da = paramLang() === 'da';
  const what = describeConstraint(blocking, doc);
  const pending: ConflictPending = { cmd: cmdName, removeId, stamp: constraintsStamp(doc), ...payload, ...opts };
  const options = [{ label: da ? `Fjern "${what}" og anvend` : `Remove "${what}" & apply`, keyword: 'REMOVE' }];
  if (opts.back) options.push({ label: da ? 'Ret værdi' : 'Change value', keyword: 'VALUE' });
  options.push({ label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' });
  return {
    name: 'CONSTRAINT_RESOLVE',
    step: 0,
    prompt: da
      ? `${cmdName}: Fjern "${what}" og anvend den nye binding${opts.back ? ', eller skriv en ny værdi' : ''}:`
      : `${cmdName}: Remove "${what}" and apply the new constraint${opts.back ? ', or type a new value' : ''}:`,
    options,
    points: [],
    pendingText: JSON.stringify(pending),
  };
}

/** End/vertex points a point-level Fix can pin (index → position). */
function fixablePoints(e: CadEntity): Array<{ index: number; p: Point2D }> {
  switch (e.type) {
    case 'line':
      return [{ index: 0, p: e.p1 }, { index: 1, p: e.p2 }];
    case 'arc':
      return [
        { index: 0, p: { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) } },
        { index: 1, p: { x: e.center.x + e.radius * Math.cos(e.endAngle), y: e.center.y + e.radius * Math.sin(e.endAngle) } },
      ];
    case 'polyline':
      return e.vertices.map((v, index) => ({ index, p: { x: v.x, y: v.y } }));
    default:
      return [];
  }
}

function buildGeomConstraintForSingle(
  kind: GeometricConstraintKind,
  e: CadEntity,
  clickPt?: Point2D,
  /** GCFIX: a click within this distance of an end/vertex locks only that point. */
  pointFixTol?: number,
): ParametricConstraint {
  let pointIndices: number[] | undefined;
  let anchorPoints: Array<{ x: number; y: number }> | undefined;
  if ((kind === 'horizontal' || kind === 'vertical') && e.type === 'polyline' && clickPt) {
    pointIndices = closestPolylineEdgeIndices(e, clickPt);
  }
  if (kind === 'fix' && clickPt && pointFixTol !== undefined && pointFixTol > 0) {
    let best: { index: number; p: Point2D } | null = null;
    // Only a click clearly at an end pins that point: within the pick tolerance AND within a quarter of the
    // shortest segment, so on a short line (or zoomed out) a click on the line still locks the whole object.
    const cands = fixablePoints(e);
    let minSeg = Infinity;
    for (let k = 1; k < cands.length; k++) {
      minSeg = Math.min(minSeg, Math.hypot(cands[k].p.x - cands[k - 1].p.x, cands[k].p.y - cands[k - 1].p.y));
    }
    let bestD = Number.isFinite(minSeg) ? Math.min(pointFixTol, minSeg / 4) : pointFixTol;
    for (const cand of cands) {
      const d = Math.hypot(cand.p.x - clickPt.x, cand.p.y - clickPt.y);
      if (d <= bestD) {
        bestD = d;
        best = cand;
      }
    }
    if (best) {
      pointIndices = [best.index];
      anchorPoints = [{ x: best.p.x, y: best.p.y }];
    }
  }
  return {
    id: createId('con'),
    category: 'geometric',
    kind,
    entityIds: [e.id],
    ...(pointIndices ? { pointIndices } : {}),
    ...(anchorPoints ? { anchorPoints } : {}),
  };
}

/** Find an already-shared endpoint pair between `e1` and `e2` (within scale-aware tolerance). When several pairs meet (e.g. a closed loop), choose the one nearest the clicks. */
function sharedEndpointPair(
  e1: CadEntity,
  e2: CadEntity,
  p1: Point2D,
  p2: Point2D,
  includeCenter: boolean,
): [number, number] | undefined {
  const pts1 = entityConstraintPoints(e1, includeCenter);
  const pts2 = entityConstraintPoints(e2, includeCenter);
  if (pts1.length === 0 || pts2.length === 0) return undefined;
  let extent = 1;
  let minSpan = Infinity;
  for (const pts of [pts1, pts2]) {
    for (let a = 0; a < pts.length; a++) {
      const pa = pts[a].point;
      extent = Math.max(extent, Math.abs(pa.x), Math.abs(pa.y));
      for (let b = a + 1; b < pts.length; b++) {
        const d = dist(pa, pts[b].point);
        if (d > 1e-12 && d < minSpan) minSpan = d;
      }
    }
  }
  const baseTol = Math.max(1e-6, Math.min(1e-4, extent * 1e-6));
  const meetTol = Number.isFinite(minSpan) ? Math.min(baseTol, minSpan * 1e-3) : baseTol;
  const sameEntity = e1.id === e2.id;
  let bestPair: [number, number] | undefined;
  let bestClickDist = Infinity;
  let bestGap = Infinity;
  for (const a of pts1) {
    for (const b of pts2) {
      if (sameEntity && a.index === b.index) continue;
      const gap = dist(a.point, b.point);
      if (gap > meetTol) continue;
      const clickDist = dist(a.point, p1) + dist(b.point, p2);
      if (clickDist < bestClickDist - 1e-9 || (Math.abs(clickDist - bestClickDist) <= 1e-9 && gap < bestGap)) {
        bestClickDist = clickDist;
        bestGap = gap;
        bestPair = [a.index, b.index];
      }
    }
  }
  return bestPair;
}

function buildGeomConstraintForPair(
  kind: GeometricConstraintKind,
  e1: CadEntity,
  e2: CadEntity,
  p1?: Point2D,
  p2?: Point2D,
  axisId?: string,
): ParametricConstraint {
  let pointIndices: number[] | undefined;
  if ((kind === 'coincident' || kind === 'smooth') && p1 && p2) {
    const includeCenter = kind === 'coincident';
    const shared = sharedEndpointPair(e1, e2, p1, p2, includeCenter);
    const i1 = closestEndpointIndex(e1, p1, includeCenter);
    const i2 = closestEndpointIndex(e2, p2, includeCenter);
    // Click clearly near a specific endpoint (within 1/4 of the entity's endpoint span).
    const clearlyAtEnd = (e: CadEntity, p: Point2D, i: number | undefined): boolean => {
      if (i === undefined) return false;
      if (e.type === 'line') {
        const end = i === 0 ? e.p1 : e.p2;
        return dist(p, end) <= dist(e.p1, e.p2) / 4;
      }
      if (e.type === 'spline' && e.points.length >= 2) {
        const p0 = e.points[0];
        const pEnd = e.points[e.points.length - 1];
        const end = i === 0 ? p0 : pEnd;
        return dist(p, end) <= dist(p0, pEnd) / 4;
      }
      if (e.type === 'arc' && (i === 0 || i === 1)) {
        const s = { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) };
        const t = { x: e.center.x + e.radius * Math.cos(e.endAngle), y: e.center.y + e.radius * Math.sin(e.endAngle) };
        const end = i === 0 ? s : t;
        return dist(p, end) <= Math.max(dist(s, t), e.radius) / 4;
      }
      return true;
    };
    if (kind === 'smooth') {
      // Smooth join: if the two curves already meet at a shared endpoint, always use that junction
      // regardless of where along the line/curve the user clicked; otherwise use the ends nearest the clicks.
      if (shared) {
        pointIndices = shared;
      } else if (i1 !== undefined && i2 !== undefined) {
        pointIndices = [i1, i2];
      }
    } else if (shared) {
      // Coincident: if the entities already meet at a shared endpoint, use that shared point unless the user
      // explicitly clicked clearly on BOTH ends of a different pair (e.g. closing the far ends into a loop).
      const explicitOtherEnds =
        i1 !== undefined &&
        i2 !== undefined &&
        (i1 !== shared[0] || i2 !== shared[1]) &&
        clearlyAtEnd(e1, p1, i1) &&
        clearlyAtEnd(e2, p2, i2);
      pointIndices = explicitOtherEnds ? [i1, i2] : shared;
    } else {
      // Two lines clicked somewhere along their length (not clearly at an end): join the nearest pair of ends — a
      // click in the middle must never swing a line across the drawing to its far end.
      const vague = e1.type === 'line' && e2.type === 'line' && !(clearlyAtEnd(e1, p1, i1) && clearlyAtEnd(e2, p2, i2));
      if (i1 !== undefined && i2 !== undefined && !vague) pointIndices = [i1, i2];
    }
  } else if (
    (kind === 'parallel' || kind === 'perpendicular' || kind === 'collinear' || kind === 'equal' || kind === 'tangent') &&
    (e1.type === 'polyline' || e2.type === 'polyline') &&
    p1 &&
    p2
  ) {
    const i1 = e1.type === 'polyline' ? (closestPolylineEdgeIndices(e1, p1)?.[0] ?? 0) : 0;
    const i2 = e2.type === 'polyline' ? (closestPolylineEdgeIndices(e2, p2)?.[0] ?? 0) : 0;
    pointIndices = [i1, i2];
  }
  return {
    id: createId('con'),
    category: 'geometric',
    kind,
    entityIds: axisId ? [e1.id, e2.id, axisId] : [e1.id, e2.id],
    ...(pointIndices ? { pointIndices } : {}),
  };
}

function deriveDimPointIndices(
  kind: DimensionalConstraintKind,
  entities: readonly CadEntity[],
  clicks?: readonly Point2D[],
): number[] | undefined {
  if (!clicks || clicks.length === 0) return undefined;
  if (entities.length === 1) {
    const e = entities[0];
    if (e.type === 'polyline' && (kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist' || kind === 'angle')) {
      return closestPolylineEdgeIndices(e, clicks[0]);
    }
    // A radius / diameter on the curved segment of a polyline (a polyline fillet), as SKETCHDIM measures it.
    if (e.type === 'polyline' && (kind === 'radius' || kind === 'diameter')) {
      const pair = closestPolylineEdgeIndices(e, clicks[0]);
      return pair && polylineSegmentArc(e, pair[0]) ? pair : undefined;
    }
    return undefined;
  }
  if (entities.length === 2 && clicks.length >= 2) {
    if (kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist') {
      const i1 = closestEndpointIndex(entities[0], clicks[0], true);
      const i2 = closestEndpointIndex(entities[1], clicks[1], true);
      if (i1 !== undefined && i2 !== undefined) return [i1, i2];
    } else if (kind === 'angle' && (entities[0].type === 'polyline' || entities[1].type === 'polyline')) {
      // Two edges of one polyline are two entries of the same object, each with its own clicked segment.
      const i1 = entities[0].type === 'polyline' ? (closestPolylineEdgeIndices(entities[0], clicks[0])?.[0] ?? 0) : 0;
      const i2 = entities[1].type === 'polyline' ? (closestPolylineEdgeIndices(entities[1], clicks[1])?.[0] ?? 0) : 0;
      return [i1, i2];
    }
  }
  return undefined;
}

/** A preselected ellipse cannot take a rule yet: say so instead of skipping it in silence. */
function ellipseSkipLogs(cmd: string, sel: readonly CadEntity[]): string[] {
  let n = 0;
  for (const e of sel) if (e.type === 'ellipse') n++;
  return n ? [paramMsg('gcEllipseSkipped', { cmd, n })] : [];
}

/** True when the nearest unlocked object under the cursor is an ellipse, which cannot take a rule yet. */
function ellipseUnderCursor(doc: CadDocument, pt: Point2D, tol: number): boolean {
  return pickBestEntity(doc, pt, tol, (e) => !isEntityLocked(e, doc))?.type === 'ellipse';
}

/**
 * Join points uses the centre of a circle (it has no other point). Say so when the other side is not a centre
 * too, so a point never moves into the middle of a circle without a word.
 */
function circleCentreJoinLogs(cmd: string, c: ParametricConstraint, e1: CadEntity, e2: CadEntity): string[] {
  if (c.kind !== 'coincident') return [];
  const centre = (e: CadEntity, i: number | undefined) => e.type === 'circle' || (e.type === 'arc' && (i ?? 2) === 2);
  const [i1, i2] = c.pointIndices ?? [];
  const hit = (e1.type === 'circle' && !centre(e2, i2)) || (e2.type === 'circle' && !centre(e1, i1));
  return hit ? [paramMsg('gcCircleCentre', { cmd })] : [];
}

/**
 * Concentric between two round objects. The first one picked stays; but when that would pull an arc loose from the
 * outline it sits in, the other object moves instead. When both orders pull an outline apart the rule is refused and
 * nothing changes (bindinger-valg-01).
 */
function applyConcentricKeepingOutlines(
  doc: CadDocument,
  c: ParametricConstraint,
): { res: ReturnType<typeof applyDirectConstraintPatch>; c: ParametricConstraint; swapped: boolean } {
  const res = applyDirectConstraintPatch(doc, [c]);
  if (c.kind !== 'concentric' || res.rolledBack || !opensOutlineJoint(doc, res.doc)) return { res, c, swapped: false };
  const other: ParametricConstraint = { ...c, entityIds: [c.entityIds[1], c.entityIds[0]] };
  const res2 = applyDirectConstraintPatch(doc, [other]);
  if (!res2.rolledBack && !opensOutlineJoint(doc, res2.doc)) return { res: res2, c: other, swapped: true };
  return { res: { doc, rolledBack: true, warning: paramMsg('gcConcentricTear') }, c, swapped: false };
}

/** Resolve selected entities in user selection order (not document creation order!). */
function orderedSelectedEntities(doc: CadDocument, selectedIds: ReadonlySet<string>): CadEntity[] {
  if (selectedIds.size === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out: CadEntity[] = [];
  for (const id of selectedIds) {
    const e = byId.get(id);
    if (e && isEntityVisible(e, doc) && !isEntityLocked(e, doc)) out.push(e);
  }
  return out;
}

// --- A whole figure selected before a dimension or shape-rule tool (lodret-afstand-markering-01) ---
// A selected rectangle used to give its first edge to the tool: Vertical distance bound the bottom (dY = 0) and the
// plate became a triangle. A figure is several edges, so the tool binds an edge only when the selection says which.

/** A polyline with more than one edge: selecting it does not say which edge a tool should use. */
function isMultiEdgePolyline(e: CadEntity): boolean {
  if (e.type !== 'polyline') return false;
  const n = e.vertices.length;
  return (e.closed && n > 2 ? n : n - 1) > 1;
}

/** Two of the selected lines or polylines share an end: they are parts of one figure, not separate objects. */
function selectionHasJoinedLines(sel: readonly CadEntity[]): boolean {
  const ends: Array<{ id: string; p: Point2D }> = [];
  for (const e of sel) {
    if (e.type === 'line') ends.push({ id: e.id, p: e.p1 }, { id: e.id, p: e.p2 });
    else if (e.type === 'polyline' && e.vertices.length >= 2) {
      ends.push({ id: e.id, p: e.vertices[0] }, { id: e.id, p: e.vertices[e.vertices.length - 1] });
    }
  }
  for (let i = 0; i < ends.length; i++) {
    for (let k = i + 1; k < ends.length; k++) {
      if (ends[i].id !== ends[k].id && Math.hypot(ends[i].p.x - ends[k].p.x, ends[i].p.y - ends[k].p.y) <= 1e-6) return true;
    }
  }
  return false;
}

interface FigureEdge {
  entity: CadEntity;
  /** Solver point indices of the edge's two ends (polyline vertices, or 0/1 for a line). */
  ia: number;
  ib: number;
  a: Point2D;
  b: Point2D;
}

/**
 * The straight edges of ONE selected closed figure: a closed polyline (no arc segments), or selected lines that
 * join end to end into one closed loop. Anything else returns null.
 */
function closedFigureEdges(sel: readonly CadEntity[]): FigureEdge[] | null {
  if (sel.length === 1 && sel[0].type === 'polyline') {
    const p = sel[0];
    const n = p.vertices.length;
    const first = p.vertices[0];
    const last = p.vertices[n - 1];
    const loopsBack = n >= 4 && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-9;
    if (n < 3 || (!p.closed && !loopsBack)) return null;
    const segs = p.closed ? n : n - 1;
    const out: FigureEdge[] = [];
    for (let i = 0; i < segs; i++) {
      if (polylineSegmentArc(p, i)) return null;
      const j = (i + 1) % n;
      const a = p.vertices[i];
      const b = p.vertices[j];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-9) out.push({ entity: p, ia: i, ib: j, a, b });
    }
    return out.length >= 3 ? out : null;
  }
  if (sel.length < 3 || !sel.every((e) => e.type === 'line')) return null;
  const lines = sel as Extract<CadEntity, { type: 'line' }>[];
  let extent = 1;
  for (const l of lines) extent = Math.max(extent, Math.abs(l.p1.x), Math.abs(l.p1.y), Math.abs(l.p2.x), Math.abs(l.p2.y));
  const tol = 1e-6 * extent;
  const same = (p: Point2D, q: Point2D) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
  const parent = lines.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < lines.length; i++) {
    for (const end of [lines[i].p1, lines[i].p2]) {
      let meets = 0;
      for (let k = 0; k < lines.length; k++) {
        if (k === i) continue;
        if (same(end, lines[k].p1) || same(end, lines[k].p2)) {
          meets++;
          parent[find(i)] = find(k);
        }
      }
      if (meets !== 1) return null;
    }
  }
  if (lines.some((_, i) => find(i) !== find(0))) return null;
  return lines.map((l) => ({ entity: l, ia: 0, ib: 1, a: l.p1, b: l.p2 }));
}

/**
 * Vertical distance on a whole figure means its height, Horizontal distance its width. Only an edge that runs
 * exactly along that direction across the full figure says so; the leftmost (height) or lowest (width) is used, with
 * its lower / left end first so that end stays put. Null when no edge does (a skewed or rounded figure).
 */
function figureSpanTarget(
  edges: readonly FigureEdge[],
  kind: 'horizontalDist' | 'verticalDist',
): { edge: FigureEdge; pointIndices: [number, number]; value: number; part: 'height' | 'width' } | null {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const e of edges) {
    for (const p of [e.a, e.b]) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  const vertical = kind === 'verticalDist';
  const span = vertical ? maxY - minY : maxX - minX;
  const tol = 1e-6 * Math.max(1, maxX - minX, maxY - minY);
  if (!(span > tol)) return null;
  let best: FigureEdge | null = null;
  for (const e of edges) {
    const across = vertical ? Math.abs(e.b.x - e.a.x) : Math.abs(e.b.y - e.a.y);
    const along = vertical ? Math.abs(e.b.y - e.a.y) : Math.abs(e.b.x - e.a.x);
    if (across > tol || Math.abs(along - span) > tol) continue;
    const key = vertical ? Math.min(e.a.x, e.b.x) : Math.min(e.a.y, e.b.y);
    const bestKey = best ? (vertical ? Math.min(best.a.x, best.b.x) : Math.min(best.a.y, best.b.y)) : Infinity;
    if (key < bestKey - tol) best = e;
  }
  if (!best) return null;
  const aFirst = vertical ? best.a.y <= best.b.y : best.a.x <= best.b.x;
  return {
    edge: best,
    pointIndices: aFirst ? [best.ia, best.ib] : [best.ib, best.ia],
    value: span,
    part: vertical ? 'height' : 'width',
  };
}

/** The click is on the centre of this circle or arc (within the pick distance). */
function isRoundCentreClick(e: CadEntity, pt: Point2D, tol: number): boolean {
  return (e.type === 'circle' || e.type === 'arc') && Math.hypot(pt.x - e.center.x, pt.y - e.center.y) <= tol;
}

/**
 * The visible, unlocked circle or arc whose centre was clicked, nearest first (bindinger-valg-01): a hole is placed
 * from its centre, and there is nothing drawn there to hit.
 */
function roundCentreAt(doc: CadDocument, pt: Point2D, tol: number, ok: (e: CadEntity) => boolean): CadEntity | null {
  let best: CadEntity | null = null;
  let bestD = Infinity;
  for (const e of doc.entities) {
    if ((e.type !== 'circle' && e.type !== 'arc') || !isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
    const d = Math.hypot(pt.x - e.center.x, pt.y - e.center.y);
    if (d <= tol && d < bestD && ok(e)) {
      best = e;
      bestD = d;
    }
  }
  return best;
}

/** "Vertical distance · height, left edge": the tool name plus the part of the figure it binds. */
function figurePartLabel(kind: DimensionalConstraintKind, part: 'height' | 'width'): string {
  return `${constraintKindName(kind)} · ${paramMsg(part === 'height' ? 'figHeight' : 'figWidth')}`;
}

/** A single edge that lies across the measured direction measures 0 for Horizontal / Vertical distance. */
function measuresZeroAcross(kind: DimensionalConstraintKind, measured: number | null, e: CadEntity): boolean {
  if (kind !== 'horizontalDist' && kind !== 'verticalDist') return false;
  if (measured === null || !Number.isFinite(measured)) return false;
  let size = 1;
  if (e.type === 'line') size = Math.max(size, Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y));
  else if (e.type === 'polyline') for (const v of e.vertices) size = Math.max(size, Math.abs(v.x), Math.abs(v.y));
  return Math.abs(measured) <= 1e-9 * size;
}

/** Two edges of one polyline can take these rules (the solver keeps both edges in the same object). */
const SAME_FIGURE_EDGE_RULES = new Set<GeometricConstraintKind>(['parallel', 'perpendicular', 'equal', 'collinear']);

/**
 * Start any Free2dCad v3.0 command. Returns `null` if `cmd` is handled by core `commandRunner.ts`.
 */
// Only types whose size the renderer actually scales with CANNOSCALE (getAnnotativeScaleFactor): never claim more.
const ANNOTATIVE_TYPES = new Set(['text', 'mtext']);

export function makeSelectedTextAnnotative(state: ActiveCommandState, doc: CadDocument): CommandActionResult {
  const selected = new Set(state.entityIds);
  const ids = new Set(doc.entities
    .filter((e) => selected.has(e.id) && ANNOTATIVE_TYPES.has(e.type) && !e.paperHeightMm && !isEntityLocked(e, doc))
    .map((e) => e.id));
  if (ids.size === 0) {
    const pick = createVerbFirstPickState('CANNOSCALE', 'the text to make annotative', 'Pick unlocked text or multiline text.');
    return { ...pick, selection: new Set() };
  }
  const markText = (drawing: CadDocument): CadDocument => {
    const scale = getActiveAnnotationScale(drawing);
    const convertScale = Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 1e-9 ? scale : 1;
    return {
      ...drawing,
      entities: drawing.entities.map((entity) => {
        if (!ids.has(entity.id)) return entity;
        if (entity.annotative) return entity;
        if (convertScale !== 1 && entity.type === 'text') {
          const nextH = Math.max(1e-6, Number((entity.height / convertScale).toPrecision(6)));
          return { ...entity, height: nextH, annotative: true };
        }
        if (convertScale !== 1 && entity.type === 'mtext') {
          const nextH = Math.max(1e-6, Number((entity.height / convertScale).toPrecision(6)));
          const nextW = entity.width > 0 ? Math.max(1e-6, Number((entity.width / convertScale).toPrecision(6))) : entity.width;
          return { ...entity, height: nextH, width: nextW, annotative: true };
        }
        return { ...entity, annotative: true };
      }),
    };
  };
  return {
    // Completing a canvas pick returns to the scale list so the user can try a scale immediately.
    nextState: state.step === -1 ? tryStartV3Command('CANNOSCALE', markText(doc), ids)?.nextState ?? null : null,
    docPatch: markText,
    pushUndo: true,
    selection: ids,
    logs: [historyLineCount(ids.size,
      'CANNOSCALE: 1 object is now annotative and follows {scale}.', 'CANNOSCALE: {count} objects are now annotative and follow {scale}.',
      { scale: formatDrawingScale(getActiveAnnotationScale(doc)) })],
  };
}

/** Ids of the selected entities of one type, in pick order (Set insertion order). */
function pickedOfType(doc: CadDocument, selectedIds: ReadonlySet<string>, type: CadEntity['type']): string[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  return [...selectedIds].filter((id) => byId.get(id)?.type === type);
}

// ---------------------------------------------------------------------------
// GRADIENT: shares HATCH's area detection, hover outline and settings dialog
// ---------------------------------------------------------------------------

const GRADIENT_DEFAULTS = { color1: '#0ea5e9', color2: '#1e3a8a', angle: 45, opacity: 0.65 };

function gradientSettings(doc: CadDocument) {
  return {
    color1: doc.settings.gradientColor1 ?? GRADIENT_DEFAULTS.color1,
    color2: doc.settings.gradientColor2 ?? GRADIENT_DEFAULTS.color2,
    angle: doc.settings.gradientAngle ?? GRADIENT_DEFAULTS.angle,
    opacity: doc.settings.gradientOpacity ?? GRADIENT_DEFAULTS.opacity,
  };
}

function styleLabel(style: string): string {
  return style.charAt(0).toUpperCase() + style.slice(1).toLowerCase();
}

/**
 * GRADIENT prompt/chips after the Hatch & Gradient dialog changed the colours or style while the command
 * runs (the ghost already follows the settings; this keeps the prompt text in step). Same state when
 * nothing changed.
 */
export function refreshGradientState(state: ActiveCommandState, doc: CadDocument): ActiveCommandState {
  if (state.name !== 'GRADIENT') return state;
  const next = gradientState(doc, (doc.settings.gradientStyle ?? state.mode ?? 'linear') as string);
  const previous = state.options.find((option) => option.keyword === 'S')?.colorSwatches;
  const colors = next.options.find((option) => option.keyword === 'S')?.colorSwatches;
  if (next.prompt === state.prompt && previous?.[0] === colors?.[0] && previous?.[1] === colors?.[1]) return state;
  return { ...state, prompt: next.prompt, options: next.options, mode: next.mode };
}

/** "the area" / "an area with 2 holes" / "3 separate areas with 1 hole" for the fill message. */
function fillWhat(loops: Point2D[][]): HistoryText {
  const { pieces, holes } = describeFillLoops(loops);
  const h = holes > 0 ? historyCount(holes, ' with 1 hole', ' with {count} holes') : '';
  if (pieces > 1) return historyPart('{count} separate areas{holes}', { count: pieces, holes: h });
  return holes > 0 ? historyPart('an area{holes}', { holes: h }) : historyPart('the area');
}

/** Honest associativity note: only loops that came from one closed shape follow later edits. */
function assocNote(ids: readonly (string | null)[], fromRegion = false): HistoryText | '' {
  const linked = ids.filter((id) => !!id).length;
  if (linked === 0 && fromRegion) return historyPart(' (regions are not linked: fill again after editing the region)');
  if (linked === 0) return ids.length ? historyPart(' (not linked: its boundary was traced from separate objects — click again after editing them)') : '';
  if (linked === ids.length) return historyPart(' (follows its boundary when the shape is edited)');
  return fromRegion
    ? historyPart(' (only {linked} of {count} boundary loops follow edits — the ones made of a single closed shape; loops from a region stay as they are)', { linked, count: ids.length })
    : historyPart(' (only {linked} of {count} boundary loops follow edits — the ones made of a single closed shape; loops traced from separate lines stay as they are)', { linked, count: ids.length });
}

function gradientState(doc: CadDocument, style: string): ActiveCommandState {
  const g = gradientSettings(doc);
  return {
    name: 'GRADIENT',
    step: 0,
    prompt: `GRADIENT (${styleLabel(style)}): Hover inside an area to preview. Click to fill, Enter to finish:`,
    options: [
      { label: style === 'linear' ? '● Linear' : 'Linear', keyword: 'LINEAR' },
      { label: style === 'radial' ? '● Radial' : 'Radial', keyword: 'RADIAL' },
      { label: style === 'cylindrical' ? '● Cylindrical' : 'Cylindrical', keyword: 'CYLINDRICAL' },
      { label: 'Colours & angle…', keyword: 'S', colorSwatches: [g.color1, g.color2] },
    ],
    points: [],
    mode: style,
  };
}

function makeGradient(
  doc: CadDocument,
  loops: Point2D[][],
  associativeIds: (string | null)[],
  style: GradientEntity['gradientStyle'],
  fromRegion = false,
  associativeLoopGroups?: (string[] | null)[],
): CommandActionResult {
  const g = gradientSettings(doc);
  const target = fillTargetLayer(doc);
  const hasAssoc = associativeIds.some((id) => !!id);
  const hasGroupAssoc = Boolean(associativeLoopGroups?.some((grp) => grp !== null && grp.length > 0));
  const ent: GradientEntity = {
    ...makeBaseProps(doc),
    layer: target.layer,
    type: 'gradient',
    loops,
    color1: g.color1,
    color2: g.color2,
    gradientStyle: style,
    angle: g.angle,
    opacity: g.opacity,
    ...(hasAssoc ? { associativeIds } : {}),
    ...(hasGroupAssoc ? { associativeLoopGroups } : {}),
  };
  // Exact loop areas from the source curves (area-polylinjebuer-01).
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const exactLoops = exactFillLoopTags(doc, loops, associativeIds.map((id) => (id ? byId.get(id) ?? null : null)), fillExactTags(doc.entities));
  if (exactLoops) ent.exactLoops = exactLoops;
  return {
    nextState: null,
    docPatch: (d) => {
      const withLayer = target.createLayer ? ensureLayer(d, target.layer, '#38bdf8') : d;
      return { ...withLayer, entities: insertFillInDrawOrder(withLayer, ent, associativeIds) };
    },
    pushUndo: true,
    logs: [
      historyLine('GRADIENT: Filled {what} with a {style} gradient on layer {layer}{note}.', {
        what: fillWhat(loops), style: historyPart(style), layer: target.layer, note: assocNote(associativeIds, fromRegion),
      }),
    ],
  };
}

// ---------------------------------------------------------------------------
// SPIRAL (HELIX): flat 2D spiral with selectable turns and direction
// ---------------------------------------------------------------------------

const spiralPrefs = { turns: 3, ccw: true };

function spiralPrompt(base: string): string {
  return `${base} (${spiralPrefs.turns} turns, ${spiralPrefs.ccw ? 'counter-clockwise' : 'clockwise'}):`;
}

function spiralOptions() {
  return [
    { label: `Turns: ${spiralPrefs.turns}…`, keyword: 'T' },
    { label: spiralPrefs.ccw ? 'Direction: counter-clockwise' : 'Direction: clockwise', keyword: 'D' },
  ];
}

function spiralStepPrompt(state: ActiveCommandState): string {
  if (state.step === 0) return spiralPrompt('SPIRAL: Click the centre point');
  if (state.step === 1) return spiralPrompt('SPIRAL: Click or type the inner (start) radius');
  const r1 = state.numbers?.[0] ?? 10;
  return spiralPrompt(`SPIRAL (inner R=${r1.toFixed(1)}): Click or type the outer (end) radius`);
}

function curveLayer(doc: CadDocument): string {
  const layers = getLayerMap(doc);
  const current = layers.get(doc.currentLayer.toLowerCase());
  if (current && current.name !== '0' && current.visible && !current.frozen && !current.locked) return current.name;
  for (let index = 1; ; index++) {
    const name = index === 1 ? 'CURVES' : `CURVES-${index}`;
    const layer = layers.get(name.toLowerCase());
    if (!layer) return name;
    if (layer.visible && !layer.frozen && !layer.locked) return layer.name;
  }
}

function appendCurve(doc: CadDocument, ent: CadEntity): CadDocument {
  const withLayer = ensureLayer(doc, ent.layer, '#e6edf3');
  return { ...withLayer, entities: [...withLayer.entities, ent] };
}

function makeSpiral(doc: CadDocument, center: Point2D, r1: number, r2: number): CommandActionResult {
  const pts = generateHelix2D(center, r1, r2, spiralPrefs.turns, spiralPrefs.ccw, 32);
  const ent: CadEntity = {
    ...makeBaseProps(doc),
    layer: curveLayer(doc),
    type: 'polyline',
    vertices: pts.map((p) => ({ x: p.x, y: p.y })),
    closed: false,
  };
  return {
    nextState: null,
    docPatch: (d) => appendCurve(d, ent),
    pushUndo: true,
    logs: [
      historyLine(spiralPrefs.ccw
        ? 'SPIRAL: Created a flat 2D spiral, {turns} counter-clockwise (inner R={inner}, outer R={outer}).'
        : 'SPIRAL: Created a flat 2D spiral, {turns} clockwise (inner R={inner}, outer R={outer}).', {
        turns: historyCount(spiralPrefs.turns, '1 turn', '{count} turns'), inner: r1.toFixed(1), outer: r2.toFixed(1),
      }),
    ],
  };
}

// ---------------------------------------------------------------------------
// SKETCH: real freehand — drag with the left mouse button; clicks still add points
// ---------------------------------------------------------------------------

const sketchPrefs = { smooth: 1.5, type: 'polyline' as 'polyline' | 'spline' };

function sketchState(doc: CadDocument, points: Point2D[], strokes: number): ActiveCommandState {
  void doc;
  return {
    name: 'SKETCH',
    step: strokes,
    prompt:
      points.length > 0
        ? `SKETCH: ${points.length} clicked point(s) — click the next point, or press Enter to finish this line:`
        : `SKETCH: Hold the left mouse button and drag to draw freehand (${strokes} stroke(s) so far). Esc or Enter when done:`,
    options: [
      { label: `Smoothing: ${sketchPrefs.smooth} px…`, keyword: 'TOL' },
      { label: sketchPrefs.type === 'spline' ? 'Result: Spline' : 'Result: Polyline', keyword: 'TYPE' },
      { label: 'Done', keyword: 'DONE' },
    ],
    points,
    ...(points.length > 0 ? { basePoint: points[points.length - 1] } : {}),
  };
}

/** Freehand stroke from SKETCH (mouse drag). `pixelSize` = world units per screen pixel. */
export function handleV3CommandStroke(
  state: ActiveCommandState,
  strokePts: readonly Point2D[],
  doc: CadDocument,
  pixelSize: number,
): CommandActionResult | null {
  if (state.name !== 'SKETCH') return null;
  // A drag after some clicked points continues the same line from the last clicked point.
  const raw = state.points.length > 0 ? [...state.points, ...strokePts] : strokePts;
  if (raw.length < 2) return { nextState: state };
  const eps = Math.max(1e-9, sketchPrefs.smooth * Math.max(pixelSize, 1e-9));
  const simplified = simplifyPolylineDP(raw, eps);
  if (simplified.length < 2) return { nextState: state };
  const base = { ...makeBaseProps(doc), layer: curveLayer(doc) };
  const ent: CadEntity =
    sketchPrefs.type === 'spline' && simplified.length >= 3
      ? { ...base, type: 'spline', points: simplified, closed: false }
      : { ...base, type: 'polyline', vertices: simplified.map((p) => ({ x: p.x, y: p.y })), closed: false };
  const strokes = (state.step ?? 0) + 1;
  return {
    nextState: sketchState(doc, [], strokes),
    docPatch: (d) => appendCurve(d, ent),
    pushUndo: true,
    logs: [historyLine('SKETCH: Freehand stroke {stroke} → {type} with {points} points (from {samples} samples).', {
      stroke: strokes, type: ent.type, points: simplified.length, samples: raw.length,
    })],
  };
}

// ---------------------------------------------------------------------------
// ELLIPSEARC: one builder for ghost preview and the final arc
// ---------------------------------------------------------------------------

/** Ellipse parameter for the ray from the centre at polar angle `phi` (relative to the major axis). */
function ellipseParamForPolar(rx: number, ry: number, phi: number): number {
  return Math.atan2(rx * Math.sin(phi), ry * Math.cos(phi));
}

function buildEllipseArc(
  doc: CadDocument,
  pts: readonly Point2D[],
  cursor: Point2D | null,
): Extract<CadEntity, { type: 'ellipse' }> | null {
  const all = cursor ? [...pts, cursor] : [...pts];
  if (all.length < 2) return null;
  const c = all[0];
  const rx = dist(c, all[1]);
  if (rx < 1e-9) return null;
  const rot = angleBetweenPoints(c, all[1]);
  let ry = rx * 0.5;
  if (all.length >= 3) {
    // Minor radius = distance from the major axis line.
    const ux = Math.cos(rot);
    const uy = Math.sin(rot);
    const dx = all[2].x - c.x;
    const dy = all[2].y - c.y;
    ry = Math.max(rx * 1e-3, Math.abs(-dx * uy + dy * ux));
  }
  const base = { ...makeBaseProps(doc), type: 'ellipse' as const, center: c, rx, ry, rotation: rot };
  if (all.length < 4) return base;
  const t1 = ellipseParamForPolar(rx, ry, angleBetweenPoints(c, all[3]) - rot);
  if (all.length < 5) return base;
  const t2 = ellipseParamForPolar(rx, ry, angleBetweenPoints(c, all[4]) - rot);
  return { ...base, startAngle: t1, endAngle: t2 };
}

const ELLIPSEARC_PROMPTS = [
  'ELLIPSEARC (part of an ellipse) step 1 of 5: Click the centre:',
  'ELLIPSEARC step 2 of 5: Click the end of the long (major) axis:',
  'ELLIPSEARC step 3 of 5: Click to set the short (minor) radius:',
  'ELLIPSEARC step 4 of 5: Click where the arc starts (counter-clockwise from here):',
  'ELLIPSEARC step 5 of 5: Click where the arc ends:',
];

// ---------------------------------------------------------------------------
// BLEND helpers
// ---------------------------------------------------------------------------

function nearestOpenCurve(doc: CadDocument, pt: Point2D, tol: number, excludeId?: string) {
  // An open curve within reach always wins over a closed one that happens to be nearer; a closed shape
  // is only returned when nothing open is in reach (so the click can explain why it does not blend).
  let best: { e: CadEntity; d: number } | null = null;
  let closed: { e: CadEntity; d: number } | null = null;
  for (const e of doc.entities) {
    if (e.id === excludeId || !isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
    if (e.type !== 'line' && e.type !== 'arc' && e.type !== 'polyline' && e.type !== 'spline') continue;
    const d = entityDistanceToPoint(e, pt, doc);
    if (d > tol) continue;
    const isClosed = (e.type === 'polyline' || e.type === 'spline') && Boolean(e.closed);
    if (isClosed) {
      if (!closed || d < closed.d) closed = { e, d };
    } else if (!best || d < best.d) best = { e, d };
  }
  return best ?? closed;
}

function blendSpline(doc: CadDocument, first: CadEntity, firstClick: Point2D, second: CadEntity | null, at: Point2D): SplineEntity | null {
  const g1 = getEndpointAndTangent(first, firstClick);
  if (!g1) return null;
  const g2 = second ? getEndpointAndTangent(second, at) : { point: at, tangent: { x: 0, y: 0 } };
  if (!g2) return null;
  // The exact cubic Bézier as a degree-3 CV spline (4 control vertices, clamped): it leaves and enters the
  // curves exactly along their tangents, instead of a fit-point spline that bends away at the ends.
  const cv = blendControlPoints(g1.point, g1.tangent, g2.point, g2.tangent);
  if (!cv) return null;
  return {
    ...makeBaseProps(doc),
    layer: first.layer,
    type: 'spline',
    points: cv,
    closed: false,
    mode: 'cv',
    degree: 3,
  };
}

function blendOptions(join: boolean) {
  return [{ label: join ? 'Result: Joined polyline' : 'Result: Blend spline only', keyword: 'JOIN' }];
}

function blendPrompt(step: number, join: boolean): string {
  const pick = step === 0
    ? 'Click near the first open curve end.'
    : 'Hover at the second curve end to preview, then click.';
  const effect = join ? 'Replaces curves of equal width with one polyline.' : 'Adds a blend spline.';
  return `BLEND: ${pick} ${effect}`;
}

function blendSourceWidth(entity: CadEntity): number {
  return entity.type === 'polyline' ? Math.max(0, entity.width ?? 0) : 0;
}

function blendPathVertices(entity: CadEntity): readonly PolylineVertex[] {
  switch (entity.type) {
    case 'line':
      return [entity.p1, entity.p2];
    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      return [{ ...start, bulge: arcToBulge(entity.startAngle, entity.endAngle, entity.clockwise) }, end];
    }
    case 'polyline':
      return entity.vertices;
    case 'spline': {
      const segmentsPerSpan = Math.max(4, Math.min(128, Math.floor(8192 / (entity.points.length - 1))));
      return sampleSplineEntity(entity, segmentsPerSpan);
    }
    default:
      return [];
  }
}

function orientBlendPath(vertices: readonly PolylineVertex[], attachment: Point2D, attachAtStart: boolean): readonly PolylineVertex[] {
  const nearerStart = dist(attachment, vertices[0]) <= dist(attachment, vertices[vertices.length - 1]);
  return nearerStart === attachAtStart ? vertices : reversePolylineVertices(vertices, false);
}

function joinBlendedCurves(first: CadEntity, blend: SplineEntity, second: CadEntity, width: number): CommandActionResult | null {
  const sameSource = first.id === second.id;
  const firstPath = blendPathVertices(first);
  const secondPath = sameSource ? firstPath : blendPathVertices(second);
  const samples = sampleSplineEntity(blend, 128);
  if (firstPath.length < 2 || secondPath.length < 2 || samples.length < 4) return null;
  const last = samples.length - 1;
  const tolerance = dist(samples[0], samples[last]) * 0.001;
  // Keep the first and last short chords for the tangents, and simplify the
  // interior with a scale-relative deviation bound instead of keeping 129 grips.
  const bridge = [samples[0], ...simplifyPolylineDP(samples.slice(1, last), tolerance), samples[last]];

  // Follow the picked ends in order. Other coincident endpoints can belong to
  // an earlier part of the path and must not take precedence over the blend.
  const start = orientBlendPath(firstPath, bridge[0], false);
  const vertices = start.slice(0, -1).map((vertex) => ({ ...vertex }));
  if (sameSource) {
    vertices.push(...bridge);
  } else {
    const end = orientBlendPath(secondPath, bridge[bridge.length - 1], true);
    vertices.push(...bridge.slice(0, -1));
    for (const vertex of end) vertices.push({ ...vertex });
  }
  const closed = dist(vertices[0], vertices[vertices.length - 1]) <= 1e-8;
  if (closed) vertices.pop();

  const ent: PolylineEntity = {
    id: createId(),
    type: 'polyline',
    layer: first.layer,
    color: first.color,
    colorAci: first.colorAci,
    colorTrueColor: first.colorTrueColor,
    linetype: first.linetype,
    ltscale: first.ltscale,
    lineweight: first.lineweight,
    transparency: first.transparency,
    url: first.url,
    annotative: first.annotative,
    sectionStyleId: first.sectionStyleId,
    plotStyleName: first.plotStyleName,
    groupId: first.groupId === second.groupId ? first.groupId : undefined,
    vertices,
    closed,
    width: width || undefined,
  };
  const consumedIds = new Set([first.id, second.id]);
  return {
    nextState: null,
    docPatch: (d) => pruneOrphanedConstraints({ ...d, entities: [...d.entities.filter((e) => !consumedIds.has(e.id)), ent] }),
    pushUndo: true,
    selection: new Set([ent.id]),
    logs: [historyLine('BLEND: Replaced the source curves with one joined polyline on layer {layer}. Ctrl+Z restores the sources.', { layer: ent.layer })],
  };
}

// ---------------------------------------------------------------------------
// SUPERHATCH: canvas fill step (click inside areas), item-from-selection step
// ---------------------------------------------------------------------------

interface SuperHatchStatePayload {
  opts: SuperHatchOptions;
  pending: Record<string, BlockDefinition>;
}

const shPayloadCache: { text: string | undefined; value: SuperHatchStatePayload | null } = { text: undefined, value: null };
/** The fill settings carried by the command state (parsed once per change, never per mouse move). */
function shPayload(state: ActiveCommandState): SuperHatchStatePayload | null {
  if (state.pendingText === shPayloadCache.text) return shPayloadCache.value;
  let value: SuperHatchStatePayload | null = null;
  try {
    value = state.pendingText ? (JSON.parse(state.pendingText) as SuperHatchStatePayload) : null;
  } catch {
    value = null;
  }
  shPayloadCache.text = state.pendingText;
  shPayloadCache.value = value;
  return value;
}

function shDescribe(opts: SuperHatchOptions, doc: CadDocument): string {
  const u = doc.settings.units;
  const spacing =
    opts.spacingMode === 'joint'
      ? `joint ${opts.spacingX}${opts.spacingY !== opts.spacingX ? `×${opts.spacingY}` : ''} ${u}`
      : `centre-to-centre ${opts.spacingX}${opts.spacingY !== opts.spacingX ? `×${opts.spacingY}` : ''} ${u}`;
  const pattern = opts.pattern === 'running' ? 'running bond' : opts.pattern === 'third' ? '⅓ bond' : 'grid';
  return `${opts.items.join(' + ')}, ${spacing}, ${pattern}${opts.angleDeg ? ` ${opts.angleDeg}°` : ''}`;
}

/** Canvas step after the SuperHatch dialog: click inside one area after another. */
export function createSuperHatchFillState(
  doc: CadDocument,
  opts: SuperHatchOptions,
  pending: Record<string, BlockDefinition> = {},
  filled = 0,
): ActiveCommandState {
  return {
    name: 'SUPERHATCH',
    step: filled,
    mode: 'FILL',
    pendingText: JSON.stringify({ opts, pending } satisfies SuperHatchStatePayload),
    prompt: `SUPERHATCH (${shDescribe(opts, doc)}): Click inside an area to fill — the preview shows the result. ${filled > 0 ? `${filled} area(s) filled. ` : ''}Enter when done:`,
    options: [
      { label: 'Change item / pattern…', keyword: 'S' },
      { label: 'Done', keyword: 'DONE' },
    ],
    points: [],
  };
}

/** Verb-first step: pick the geometry that becomes the SuperHatch item. */
export function createSuperHatchItemPickState(preIds: string[] = []): ActiveCommandState {
  return {
    name: 'SUPERHATCH',
    step: -1,
    mode: 'SELECT',
    pendingText: 'ITEM',
    prompt: 'SUPERHATCH: Click the objects that make up ONE item (e.g. a plant or a tile), Enter to use them:',
    options: [{ label: 'Done', keyword: 'DONE' }],
    points: [],
    entityIds: preIds,
  };
}

/** Fill `loops` with the payload's items: registers library blocks, a fill layer and a named group. */
export function applySuperHatchFill(
  doc: CadDocument,
  loops: Point2D[][],
  opts: SuperHatchOptions,
  pending: Record<string, BlockDefinition>,
): CommandActionResult {
  const blocks = { ...pending, ...doc.blocks };
  const target = fillTargetLayer(doc);
  const usedNames = new Set(Object.values(doc.groups ?? {}).map((g) => g.name));
  let gName = 1;
  while (usedNames.has(`SUPERHATCH_${gName}`)) gName++;
  const groupName = `SUPERHATCH_${gName}`;
  const groupId = createId('grp');
  const res = computeSuperHatch(doc, loops, { ...opts, layer: target.layer, groupId }, blocks);
  if (res.error) return { nextState: null, logs: [historyLine('SUPERHATCH: {reason}', { reason: superHatchErrorText(res.error) })] };
  if (res.inserts.length === 0) {
    return { nextState: null, logs: ['SUPERHATCH: No item fits inside this area with the current size and spacing.'] };
  }
  const summary = formatSuperHatchSummary(res.stats, doc.settings.units);
  return {
    nextState: null,
    docPatch: (d) => {
      let next = registerSuperHatchBlocks(d, opts.items, pending);
      if (target.createLayer) next = ensureLayer(next, target.layer, '#38bdf8');
      return {
        ...next,
        groups: { ...(next.groups ?? {}), [groupId]: { name: groupName, description: `SuperHatch: ${summary}` } },
        entities: [...next.entities, ...res.inserts],
      };
    },
    pushUndo: true,
    logs: [historyLine('SUPERHATCH: {summary}. Layer {layer}, group {group} (click one item to select the whole fill).', {
      summary: superHatchSummaryText(res.stats, doc.settings.units), layer: target.layer, group: groupName,
    })],
  };
}

/** Above this many grid cells the hover preview shows only the outline. */
const SUPERHATCH_PREVIEW_MAX_CELLS = 6000;
const shPreviewCache: {
  payload: SuperHatchStatePayload | null;
  blocks: CadDocument['blocks'] | null;
  loops: Point2D[][] | null;
  inserts: CadEntity[];
  count: number;
  /** Ghost inserts + outline, rebuilt only when either changes (not on every mouse move). */
  combined: CadEntity[] | null;
  combinedInserts: CadEntity[] | null;
  combinedOutline: CadEntity[] | null;
} = {
  combined: null,
  combinedInserts: null,
  combinedOutline: null,
  payload: null,
  blocks: null,
  loops: null,
  inserts: [],
  count: 0,
};
/** Dashed outline of the hovered fill area, rebuilt only when the area changes. */
const fillOutlineCache: { loops: Point2D[][] | null; outline: CadEntity[] } = { loops: null, outline: [] };

export function tryStartV3Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  keepIsometric = false,
): CommandActionResult | null {
  // Never mutate base-model constraints while active TRACE markup overlay is enabled
  if (
    doc.activeTraceId &&
    (DIRECT_GEOM_CONSTRAINT_NAMES.has(cmd) ||
      DIRECT_DIM_CONSTRAINT_NAMES.has(cmd) ||
      cmd === 'AUTOCONSTRAINT' ||
      cmd === 'DELCONSTRAINT' ||
      cmd === 'GEOMCONSTRAINT' ||
      cmd === 'DIMCONSTRAINT')
  ) {
    return {
      nextState: null,
      logs: [paramMsg('traceBlocked', { cmd })],
    };
  }

  // Direct interactive canvas geometric constraint commands (GCHORIZONTAL, GCPERPENDICULAR, etc.)
  const gcSpec = DIRECT_GEOM_CONSTRAINTS[cmd];
  if (gcSpec) {
    const orderedSel = orderedSelectedEntities(doc, selectedIds);
    // A selected figure (several edges) does not say which edge the rule is for: never give it the first edge, ask.
    const figureSel = gcSpec.kind !== 'fix' &&
      (orderedSel.some(isMultiEdgePolyline) || (gcSpec.arity === 1 && selectionHasJoinedLines(orderedSel)));
    if (figureSel) {
      return {
        nextState: {
          name: cmd,
          step: 0,
          mode: 'PICK',
          prompt: paramMsg(gcSpec.arity === 1 ? 'figPickOne' : 'figPickFirst', { cmd, label: constraintKindName(gcSpec.kind) }),
          options: [],
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };
    }
    if (gcSpec.arity === 1) {
      const compat = orderedSel.filter((e) => isEntityCompatibleForConstraint(gcSpec.kind, e, 0));
      if (compat.length >= 1) {
        const added: ParametricConstraint[] = compat.map((e) => buildGeomConstraintForSingle(gcSpec.kind, e));
        const res = applyDirectConstraintPatch(doc, added);
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: added }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, added).doc,
          pushUndo: true,
          logs: [
            paramMsg('pickApplied', { label: `${cmd}: ${constraintKindName(gcSpec.kind)}`, n: compat.length }),
            ...ellipseSkipLogs(cmd, orderedSel),
          ],
        };
      }
    }
    if (gcSpec.arity === 2 && orderedSel.length === 2) {
      const [e1, e2] = orderedSel;
      if (
        isEntityCompatibleForConstraint(gcSpec.kind, e1, 0) &&
        isEntityCompatibleForConstraint(gcSpec.kind, e2, 1, [e1])
      ) {
        const picked = applyConcentricKeepingOutlines(doc, buildGeomConstraintForPair(gcSpec.kind, e1, e2));
        const { res, c } = picked;
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: [c] }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [
            paramMsg('pickApplied', { label: `${cmd}: ${constraintKindName(gcSpec.kind)}`, n: 2 }),
            ...(picked.swapped ? [paramMsg('gcConcentricKept', { cmd })] : []),
            ...circleCentreJoinLogs(cmd, c, e1, e2),
          ],
        };
      }
    }
    if (gcSpec.arity === 3 && orderedSel.length >= 2 && orderedSel.length <= 3) {
      const [e1, e2, axis] = orderedSel;
      const valid =
        isEntityCompatibleForConstraint('symmetric', e1, 0) &&
        isEntityCompatibleForConstraint('symmetric', e2, 1, [e1]) &&
        (!axis || isEntityCompatibleForConstraint('symmetric', axis, 2, [e1, e2]));
      if (valid) {
        const c = buildGeomConstraintForPair('symmetric', e1, e2, undefined, undefined, axis?.id);
        const res = applyDirectConstraintPatch(doc, [c]);
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: [c] }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [paramMsg('gcApplied', { cmd, label: constraintKindName('symmetric') })],
        };
      }
    }
    return {
      nextState: {
        name: cmd,
        step: 0,
        mode: 'PICK',
        prompt:
          gcSpec.kind === 'fix'
            ? paramMsg('gcFixClick', { cmd })
            : gcSpec.arity === 1
            ? paramMsg('gcClickOne', { cmd, label: constraintKindName(gcSpec.kind) })
            : paramMsg('gcFirst', { cmd, label: constraintKindName(gcSpec.kind) }),
        options: [],
        points: [],
        entityIds: [],
        clickPoints: [],
      },
      logs: ellipseSkipLogs(cmd, orderedSel),
    };
  }

  // Direct interactive canvas dimensional constraint commands (DCDISTANCE, DCRADIUS, DCANGLE, etc.)
  const dcSpec = DIRECT_DIM_CONSTRAINTS[cmd];
  if (dcSpec) {
    const prec = doc.settings.precision;
    const orderedSel = orderedSelectedEntities(doc, selectedIds);
    const pickState = (prompt: string): ActiveCommandState => ({
      name: cmd,
      step: 0,
      mode: 'PICK',
      prompt,
      options: [],
      points: [],
      entityIds: [],
      clickPoints: [],
    });
    // A whole figure selected: Vertical distance is its height, Horizontal distance its width, when one edge spans
    // it. Otherwise (a skewed figure, several figures, Length or Angle) nothing is bound until the user clicks.
    const figureEdges = dcSpec.allowTwo ? closedFigureEdges(orderedSel) : null;
    if (dcSpec.allowTwo && (figureEdges || orderedSel.some(isMultiEdgePolyline))) {
      const span = figureEdges && (dcSpec.kind === 'horizontalDist' || dcSpec.kind === 'verticalDist')
        ? figureSpanTarget(figureEdges, dcSpec.kind)
        : null;
      if (!span) {
        return { nextState: pickState(paramMsg('figPickFirst', { cmd, label: constraintKindName(dcSpec.kind) })) };
      }
      const label = figurePartLabel(dcSpec.kind, span.part);
      const canPickSide = span.edge.entity.type === 'polyline';
      const mid = { x: (span.edge.a.x + span.edge.b.x) / 2, y: (span.edge.a.y + span.edge.b.y) / 2 };
      return {
        nextState: {
          name: cmd,
          step: 2,
          mode: canPickSide ? 'PICK_OR_VALUE' : 'VALUE',
          entityIds: [span.edge.entity.id],
          clickPoints: [mid],
          numbers: [span.value],
          points: [],
          dimFigurePart: { part: span.part, pointIndices: span.pointIndices },
          prompt: paramMsg(canPickSide ? 'dcFigureOrEdge' : 'dcValue', { cmd, label, val: span.value.toFixed(prec) }),
          options: [{ label: paramMsg('lockChip', { val: span.value.toFixed(prec) }), keyword: exactValueText(span.value) }],
        },
      };
    }
    const validPreSel =
      (dcSpec.allowTwo ? orderedSel.length >= 1 && orderedSel.length <= 2 : orderedSel.length === 1) &&
      orderedSel.every((e, idx) => isEntityCompatibleForConstraint(dcSpec.kind, e, idx, orderedSel.slice(0, idx)));
    if (validPreSel) {
      const measured = measureDimensionInputValue(dcSpec.kind, orderedSel);
      if (orderedSel.length === 1 && measuresZeroAcross(dcSpec.kind, measured, orderedSel[0])) {
        // A horizontal line has no vertical distance of its own (and the reverse): measure from it to a second object.
        return {
          nextState: {
            ...pickState(paramMsg('dcZeroEdge', { cmd, label: constraintKindName(dcSpec.kind) })),
            step: 1,
            entityIds: [orderedSel[0].id],
            clickPoints: [],
          },
        };
      }
      if (measured !== null && Number.isFinite(measured)) {
        return {
          nextState: {
            name: cmd,
            step: 2,
            mode: 'VALUE',
            entityIds: orderedSel.map((e) => e.id),
            numbers: [measured],
            points: [],
            prompt: paramMsg('dcValue', { cmd, label: dimensionTargetLabel(dcSpec.kind, orderedSel), val: measured.toFixed(prec) }),
            options: [{ label: paramMsg('lockChip', { val: measured.toFixed(prec) }), keyword: exactValueText(measured) }],
          },
        };
      }
    }
    return {
      nextState: {
        name: cmd,
        step: 0,
        mode: 'PICK',
        prompt: dcSpec.allowTwo
          ? paramMsg('dcFirst', { cmd, label: constraintKindName(dcSpec.kind) })
          : paramMsg('dcCircle', { cmd, label: constraintKindName(dcSpec.kind) }),
        options: [],
        points: [],
        entityIds: [],
        clickPoints: [],
      },
      logs: ellipseSkipLogs(cmd, orderedSel),
    };
  }

  switch (cmd) {
    // --- DIALOG OPENERS ---
    case 'PARAMETERS':
      return { nextState: null, openDialog: 'parameters', logs: [paramMsg('openedParams')] };
    case 'GEOMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'geom', logs: [paramMsg('openedGeomBuilder')] };
    case 'DIMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'dim', logs: [paramMsg('openedDimBuilder')] };
    case 'APPLOAD':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'lisp', logs: ['APPLOAD: Opened the Script Console (LISP).'] };
    case 'SCRIPT':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'scr', logs: ['SCRIPT: Opened the Script Console (.scr command script).'] };
    case 'DWGCOMPARE':
      return { nextState: null, openDialog: 'compare', logs: ['DWGCOMPARE: Opened DWG Compare.'] };
    case 'COUNT':
      return { nextState: null, openDialog: 'count', logs: ['COUNT: Opened Automated Object & Block Counter.'] };
    case 'DATAEXTRACTION':
      return { nextState: null, openDialog: 'extract', logs: ['DATAEXTRACTION: Opened Parts List / BOM.'] };
    case 'TOOLPALETTES':
      return { nextState: null, openDialog: 'palettes', logs: ['TOOLPALETTES: Opened 2D CAD Symbol & Dynamic Block Library.'] };
    case 'TOLERANCE':
      return { nextState: null, openDialog: 'tolerance', logs: ['TOLERANCE: Opened ISO/ASME GD&T Feature Control Frame Builder.'] };
    case 'STYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'text', logs: ['STYLE: Opened Text Styles Manager.'] };
    case 'DIMSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'dim', logs: ['DIMSTYLE: Opened Dimension Styles Manager.'] };
    case 'LAYERSTATE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'states', logs: ['LAYERSTATE: Opened Layer States Manager.'] };
    case 'PLOTSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'ctb', logs: ['PLOTSTYLE: Opened CTB Plot Styles Manager.'] };
    case 'XREF':
      return { nextState: null, openDialog: 'xref', logs: ['XREF: Opened External References Manager.'] };
    case 'TRACE':
      return { nextState: null, openDialog: 'trace', logs: ['TRACE: Opened Review Trace (comment layers on top of the drawing).'] };
    case 'LAYOUT':
    case 'MVIEW':
    case 'PAGESETUP':
    case 'PUBLISH':
      return { nextState: null, openDialog: 'layouts', logs: [historyLine('{cmd}: Opened Layouts, MVIEW Viewports & Multi-Sheet Publish Manager.', { cmd })] };
    case 'SPELL':
      return { nextState: null, openDialog: 'spell', logs: ['SPELL: Opened Drawing Spell Checker.'] };
    case 'ALIASEDIT':
      return { nextState: null, openDialog: 'aliases', logs: ['ALIASEDIT: Opened Custom Command Alias Editor.'] };
    case 'FIELD':
      return { nextState: null, openDialog: 'field', logs: ['FIELD: Opened Dynamic CAD Field Inserter.'] };
    case 'ATTDEF':
      return { nextState: null, openDialog: 'attributes', dialogTab: 'define', logs: ['ATTDEF: Opened Block Attributes (fields & values).'] };

    // --- SPECIAL APP ACTIONS ---
    case 'PDFIMPORT':
      return { nextState: null, exportAction: 'pdfImport', logs: ['PDFIMPORT: Choose a vector PDF file to import into editable 2D CAD entities...'] };
    case 'XATTACH':
      return { nextState: null, exportAction: 'xrefAttach', logs: ['XATTACH: Choose the drawing to attach (.dwg, .dxf, or Desk2D .f2d/.json), then click where it goes (Enter = 0,0)...'] };
    case 'ETRANSMIT':
      return { nextState: null, exportAction: 'etransmit', logs: ['ETRANSMIT: Packaging DWG + DXF + F2D + assets into ZIP archive...'] };
    case 'TEMPLATE':
      return { nextState: null, exportAction: 'saveTemplate', logs: ['TEMPLATE: Saving layers, styles & blocks as .dwt drawing template...'] };
    case 'OOPS':
      return { nextState: null, exportAction: 'oops' };
    case 'ACADEMY':
      return { nextState: null, exportAction: 'toggleAcademy' };
    case 'QUICKBAR':
      return { nextState: null, exportAction: 'toggleQuickBar' };

    // --- IMMEDIATE SPACE / VIEW / SETTING COMMANDS ---
    case 'MSPACE':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: 'model' }),
        logs: ['MSPACE: Switched to Model Space.'],
      };
    case 'PSPACE':
      if (doc.layouts.length === 0) {
        return { nextState: null, openDialog: 'layouts', dialogTab: 'sheets', logs: ['PSPACE: Add a sheet to enter Paper Space.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: d.layouts[0]?.id ?? 'model' }),
        logs: [historyLine('PSPACE: Switched to Paper Space ({layout}).', { layout: doc.layouts[0]?.name ?? 'Layout 1' })],
      };
    case 'ISOPLANE': {
      const order: Array<'left' | 'top' | 'right'> = ['top', 'right', 'left'];
      const cur = doc.settings.isoplane ?? 'top';
      const nextIso = doc.settings.isometricSnap ? order[(order.indexOf(cur) + 1) % 3] : 'top';
      const enable = keepIsometric || !(doc.settings.isometricSnap && cur === 'left');
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          settings: { ...d.settings, isometricSnap: enable, isoplane: nextIso },
        }),
        logs: [
          enable
            ? nextIso === 'top'
              ? 'ISOPLANE: Isometric drafting ON — TOP plane (lines snap to 30°/90°/150°). Turn ORTHO on (F8) to lock lines to this plane; click Iso again to switch plane (Top → Right → Left → off).'
              : nextIso === 'right'
                ? 'ISOPLANE: Isometric drafting ON — RIGHT plane (lines snap to 30°/90°/150°). Turn ORTHO on (F8) to lock lines to this plane; click Iso again to switch plane (Top → Right → Left → off).'
                : 'ISOPLANE: Isometric drafting ON — LEFT plane (lines snap to 30°/90°/150°). Turn ORTHO on (F8) to lock lines to this plane; click Iso again to switch plane (Top → Right → Left → off).'
            : 'ISOPLANE: Isometric drafting OFF (back to the normal square grid).',
        ],
      };
    }
    case 'VPORTS': {
      const modes: Array<'single' | '2v' | '2h' | '4'> = ['single', '2v', '2h', '4'];
      const cur = doc.tiledVports ?? 'single';
      const next = modes[(modes.indexOf(cur) + 1) % modes.length];
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, tiledVports: next }),
        logs: [
          next === 'single'
            ? 'VPORTS: Split view OFF — one view of the drawing.'
            : next === '4'
              ? 'VPORTS: Split view 4 panes — VP1 Main (where you draw), VP2 Whole drawing, VP3 Zoom 2×, VP4 Around 0,0. Click a pane to work in it; click Split View again to change layout.'
              : next === '2v'
                ? 'VPORTS: Split view 2 panes side by side — VP1 Main (where you draw), VP2 Whole drawing. Click a pane to work in it; click Split View again to change layout.'
                : 'VPORTS: Split view 2 panes stacked — VP1 Main (where you draw), VP2 Whole drawing. Click a pane to work in it; click Split View again to change layout.',
        ],
      };
    }
    case 'DIMLUNIT':
      return {
        nextState: {
          name: 'DIMLUNIT', step: 0, points: [],
          prompt: `DIMLUNIT: 2 Decimal / 3 Engineering / 4 Architectural / 5 Fractional <${doc.dimStyle.unitFormat ?? 2}>`,
          options: linearFormats.map((label, index) => ({ label, keyword: String(index + 2) })),
        },
      };
    case 'DIMSCALE': {
      const cur = doc.dimStyle?.scale > 0 && Number.isFinite(doc.dimStyle.scale) ? doc.dimStyle.scale : 1;
      return {
        nextState: {
          name: 'DIMSCALE',
          step: 0,
          prompt: `DIMSCALE: Enter overall dimension scale factor (current ${cur}):`,
          options: [1, 2, 5, 10, 20, 50, 100].map((n) => ({
            label: `${Math.abs(n - cur) < 1e-9 ? '● ' : ''}${n}`,
            keyword: String(n),
          })),
          points: [],
        },
      };
    }
    case 'CANNOSCALE': {
      // Show the scale list instead of silently cycling (RAPPORT §4) and offer to make objects annotative.
      const cur = getActiveAnnotationScale(doc);
      const fixed = doc.entities.filter(e => validPaperHeight(e.paperHeightMm)).length;
      const canSetHeight = doc.activeSpace === 'model' && doc.entities.some(e => acceptsPaperHeight(e) && !isEntityLocked(e, doc));
      const annoCount = doc.entities.filter((e) => e.annotative && !e.paperHeightMm && ANNOTATIVE_TYPES.has(e.type)).length;
      const selCount = doc.entities.filter((e) => selectedIds.has(e.id) && ANNOTATIVE_TYPES.has(e.type) && !e.paperHeightMm && !isEntityLocked(e, doc)).length;
      return {
        nextState: {
          name: 'CANNOSCALE',
          step: 0,
          prompt: fixed || canSetHeight
            ? `CANNOSCALE: Fixed paper height: ${fixed}. Text following ${formatDrawingScale(cur)}: ${annoCount}. Choose a scale or set paper height for text and dimensions.`
            : `CANNOSCALE: Current ${formatDrawingScale(cur)}. ${annoCount} annotative ${annoCount === 1 ? 'object follows' : 'objects follow'} this scale. Pick a scale or make text annotative:`,
          options: [
            ...QUICK_DRAWING_SCALES.map((n) => ({ label: `${n === cur ? '● ' : ''}${formatDrawingScale(n)}`, keyword: formatDrawingScale(n) })),
            ...(canSetHeight
              ? [{ label: 'Height on paper', keyword: 'PAPERHEIGHT' }] : []),
            { label: selCount > 0 ? `Make ${selCount} selected annotative` : 'Select Text to Make Annotative', keyword: 'MAKEANNO' },
          ],
          points: [],
          entityIds: [...selectedIds],
        },
      };
    }
    case 'CETRANSPARENCY':
      return {
        nextState: {
          name: 'CETRANSPARENCY',
          step: 0,
          prompt: `Enter default transparency 0–90% (current ${Math.round((doc.settings.defaultTransparency ?? 0) * 100)}%):`,
          options: [
            { label: '0% (Opaque)', keyword: '0' },
            { label: '30%', keyword: '30' },
            { label: '50%', keyword: '50' },
            { label: '70%', keyword: '70' },
          ],
          points: [],
        },
      };

    // --- IMMEDIATE ONE-CLICK DOCUMENT / SELECTION OPERATIONS ---
    case 'AUDIT': {
      // Safe repairs (bad numbers, missing layer, duplicate ids) run at once; deleting objects is always confirmed.
      // The deletion list is taken from the repaired drawing, and only exactly these objects can be deleted.
      const plan = planAudit(doc);
      const readable = (items: { text: string }[]) => items.slice(0, 6).map((i) => `  • ${i.text}`);
      const more = (n: number) => (n > 6 ? [historyLine('  … and {count} more', { count: n - 6 })] : []);
      const deletionCount = plan.deletions.length;
      const lockedCount = plan.locked?.length ?? 0;
      const found = plan.repairs.length + deletionCount + lockedCount;
      const logs = [
        historyLineCount(doc.entities.length, 'AUDIT: Checked 1 object. Found {errors}, repaired {repaired}.', 'AUDIT: Checked {count} objects. Found {errors}, repaired {repaired}.', {
          errors: historyCount(found, '1 error', '{count} errors'), repaired: plan.repairsApplied,
        }),
        ...readable(plan.repairs),
        ...more(plan.repairs.length),
        ...(lockedCount > 0 ? [historyLineCount(lockedCount,
          'AUDIT: Kept 1 broken object on locked layers. Unlock the layers and run AUDIT again.',
          'AUDIT: Kept {count} broken objects on locked layers. Unlock the layers and run AUDIT again.')] : []),
      ];
      const repaired = plan.repairsApplied > 0;
      // File integrity is always drawing-wide. Only the laser check follows the selection.
      const scopeIds = selectedIds.size ? [...selectedIds] : null;
      const defer = doc.entities.length >= 1000 && typeof window !== 'undefined' && typeof Worker !== 'undefined';
      const outcome = auditOutcome({
        errors: found, repaired: plan.repairsApplied, scopeIds,
        counts: defer ? undefined : cutPathCounts(plan.repairedDoc, scopeIds),
      });
      logs.push(outcome.summary);
      if (deletionCount === 0) {
        return {
          outcome,
          nextState: null,
          executed: true,
          docPatch: repaired ? () => plan.repairedDoc : undefined,
          pushUndo: repaired,
          logs,
        };
      }
      return {
        outcome,
        nextState: {
          name: 'AUDIT',
          step: 0,
          mode: 'CONFIRM_DELETE',
          auditRepaired: repaired,
          entityIds: plan.deletions.map((i) => i.entityId).filter((v): v is string => Boolean(v)),
          prompt: `AUDIT: ${deletionCount} ${deletionCount === 1 ? 'object cannot' : 'objects cannot'} be drawn. [Show/Delete/Keep] <Show>:`,
          options: [
            { label: 'Show', keyword: 'SHOW' },
            { label: 'Delete', keyword: 'DELETE' },
            { label: 'Keep', keyword: 'KEEP' },
          ],
          points: [],
        },
        executed: true,
        docPatch: repaired ? () => plan.repairedDoc : undefined,
        pushUndo: repaired,
        logs: [
          ...logs,
          historyLineCount(deletionCount, 'AUDIT: Delete would remove this object:', 'AUDIT: Delete would remove these {count} objects:'),
          ...readable(plan.deletions),
          ...(plan.deletions.length > 6 ? [historyLine('  … and {more} more — choose Show to select all {count} on the canvas before deciding.', {
            more: plan.deletions.length - 6, count: plan.deletions.length,
          })] : []),
        ],
      };
    }
    case 'FLATTEN': {
      const { doc: flat, changedIds, changedBlockDefs } = flattenDocument2DWithStats(doc);
      const changed = changedIds.length > 0 || changedBlockDefs > 0;
      const summary = changed
        ? historyLine('Reset Z=0 on {objects}{blocks}.', {
          objects: historyCount(changedIds.length, '1 object', '{count} objects'),
          blocks: changedBlockDefs > 0 ? historyCount(changedBlockDefs, ' and 1 block definition', ' and {count} block definitions') : '',
        })
        : historyLineCount(doc.entities.length, 'The 1 object already lies on Z=0.', 'All {count} objects already lie on Z=0.');
      return {
        nextState: null,
        docPatch: changed ? () => flat : undefined,
        pushUndo: changed,
        undoLabel: changed ? `Flatten (${changedIds.length})` : undefined,
        outcome: {
          cmd: 'FLATTEN',
          summary,
          tone: changed ? 'success' : 'info',
          scope: 'drawing',
          zero: !changed,
          changedIds,
        },
        logs: [changed
          ? historyLine('FLATTEN: Reset Z=0 on {objects}{blocks}.', {
            objects: historyCount(changedIds.length, '1 object', '{count} objects'),
            blocks: changedBlockDefs > 0 ? historyCount(changedBlockDefs, ' and 1 block definition', ' and {count} block definitions') : '',
          })
          : historyLineCount(flat.entities.length,
            'FLATTEN: Normalized 1 object to clean 2D Z=0 plane (0 non-zero Z values).',
            'FLATTEN: Normalized {count} objects to clean 2D Z=0 plane (0 non-zero Z values).')],
      };
    }

    case 'LAYDEL': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: [historyLine('{cmd}: Select an object on the target layer first.', { cmd })] };
      }
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null };
      // The layer as the table spells it: a file may name it "Walls" for the layer WALLS (laymrg-retning-01).
      const layer = getLayer(doc, ent.layer).name;
      if (layer === '0') {
        return { nextState: null, logs: ['LAYDEL: Layer "0" cannot be deleted. Select an object on the layer you want to delete.'] };
      }
      // slet-lag-spoerg-01: say what the layer holds and ask Delete/Move/Cancel before anything changes.
      return startLayerDelete(doc, layer);
    }
    case 'SELECTSIMILAR': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: ['SELECTSIMILAR: Select at least one seed object first.'] };
      }
      const nextSel = selectSimilarEntities(doc, selectedIds, { matchLayer: true });
      return {
        nextState: null,
        selection: nextSel,
        logs: [historyLineCount(nextSel.size, 'SELECTSIMILAR: Selected 1 matching object.', 'SELECTSIMILAR: Selected {count} matching objects.')],
      };
    }
    case 'AUTOCONSTRAINT': {
      const targetIds =
        selectedIds.size > 0 ? [...selectedIds] : doc.entities.filter((e) => isEntityVisible(e, doc)).map((e) => e.id);
      // An empty drawing has nothing to describe: say what to draw instead of "already described".
      if (targetIds.length === 0) return { nextState: null, logs: [`AUTOCONSTRAINT: ${paramMsg('autoEmpty')}`] };
      const plan = planMinimalAutoConstraints(doc, targetIds);
      const floatingNote =
        plan.floatingRoundIds.length > 0
          ? ' ' + paramMsg('autoFloatingRounds', { n: plan.floatingRoundIds.length })
          : '';
      if (plan.candidates.length === 0) {
        return { nextState: null, logs: [`AUTOCONSTRAINT: ${paramMsg('autoNone')}${floatingNote}`] };
      }
      const res = applyAutoConstraintsFast(doc, plan.candidates);
      const budgetNote =
        res.skippedByBudget > 0 ? paramMsg('budgetSkipped', { n: res.skippedByBudget }) : '';
      if (res.acceptedCount === 0) {
        return {
          nextState: null,
          logs: [`AUTOCONSTRAINT: ${paramMsg('autoConflict')}${budgetNote}`],
        };
      }
      const skippedImplied = Math.max(0, plan.rawCount - plan.candidates.length);
      return {
        nextState: null,
        docPatch: (d) => (d === doc ? res.doc : applyAutoConstraintsFast(d, plan.candidates).doc),
        pushUndo: true,
        logs: [
          `AUTOCONSTRAINT: ${paramMsg('autoApplied', { n: res.acceptedCount, implied: skippedImplied })}${budgetNote}${floatingNote}`,
        ],
      };
    }
    case 'DELCONSTRAINT': {
      const total = doc.constraints?.length ?? 0;
      if (total === 0) return { nextState: null, logs: [paramMsg('delNothing')] };
      if (selectedIds.size > 0) {
        const ids = [...selectedIds];
        const removed = deleteConstraintsForEntities(doc, ids);
        const n = total - (removed.constraints?.length ?? 0);
        if (n === 0) return { nextState: null, logs: [paramMsg('delNone')] };
        // Removing several rules at once always asks first (a left-over selection, or one object carrying many rules).
        // A single rule goes directly (noun-first) and is one Ctrl+Z away; one marked badge uses Delete instead.
        if (n > 1) {
          const da = paramLang() === 'da';
          return {
            nextState: {
              name: 'DELCONSTRAINT',
              step: 2,
              mode: 'CONFIRM',
              prompt: paramMsg('delSomeConfirm', { n, m: ids.length }),
              options: [
                { label: da ? `Ja, slet ${n}` : `Yes, delete ${n}`, keyword: 'YES' },
                { label: da ? 'Vælg selv…' : 'Pick objects…', keyword: 'PICK' },
                { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
              ],
              points: [],
              entityIds: ids,
            },
          };
        }
        return {
          nextState: null,
          docPatch: (d) => deleteConstraintsForEntities(d, ids),
          preSolved: true, // removing rules never moves anything
          pushUndo: true,
          logs: [paramMsg('delSome', { n, m: ids.length })],
        };
      }
      // Verb-first: never wipe everything silently — ask for objects, or an explicit ALL + confirmation.
      return { nextState: delConstraintPickState(total) };
    }
    case 'REVERSE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['REVERSE: Select lines, arcs, polylines or splines first.'] };
      const applyReverse = (d: CadDocument): { doc: CadDocument; count: number; skippedFix: number } => {
        const fixedIds = new Set(
          (d.constraints ?? []).filter(isWholeEntityFix).flatMap((c) => c.entityIds),
        );
        const reversedBefore: CadEntity[] = [];
        let skippedFix = 0;
        const nextEntities = d.entities.map((e) => {
          if (!selectedIds.has(e.id) || isEntityLocked(e, d)) return e;
          if (fixedIds.has(e.id)) {
            skippedFix++;
            return e;
          }
          if (e.type === 'line') {
            reversedBefore.push(e);
            return { ...e, p1: e.p2, p2: e.p1 };
          }
          if (e.type === 'arc') {
            reversedBefore.push(e);
            return { ...e, startAngle: e.endAngle, endAngle: e.startAngle, clockwise: !e.clockwise };
          }
          if (e.type === 'polyline') {
            reversedBefore.push(e);
            return { ...e, vertices: reversePolylineVertices(e.vertices, e.closed) };
          }
          if (e.type === 'spline') {
            reversedBefore.push(e);
            return reverseSpline(e);
          }
          return e;
        });
        if (reversedBefore.length === 0) return { doc: d, count: 0, skippedFix };
        const remapped = remapConstraintsAfterReverse({ ...d, entities: nextEntities }, reversedBefore);
        return { doc: remapped, count: reversedBefore.length, skippedFix };
      };
      const preview = applyReverse(doc);
      return {
        nextState: null,
        docPatch: preview.count > 0 ? (d) => applyReverse(d).doc : undefined,
        pushUndo: preview.count > 0,
        // Reversal changes direction and remaps rule indices. World geometry stays in place.
        preSolved: true,
        logs: [
          preview.count > 0
            ? historyLineCount(preview.count, 'REVERSE: Reversed direction on 1 object{skipped}.', 'REVERSE: Reversed direction on {count} objects{skipped}.', {
              skipped: preview.skippedFix > 0 ? historyPart(' ({count} fixed skipped)', { count: preview.skippedFix }) : '',
            })
            : preview.skippedFix > 0
              ? 'REVERSE: Parametric FIX constraint prevents reversing anchored objects.'
              : 'REVERSE: No reversible unlocked objects selected.',
        ],
      };
    }
    case 'SPLINEDIT': {
      const sp = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'spline');
      if (!sp || sp.type !== 'spline') {
        return { nextState: null, logs: ['SPLINEDIT: Select a Spline first.'] };
      }
      return {
        nextState: {
          name: 'SPLINEDIT',
          step: 0,
          prompt: `SPLINEDIT (${sp.mode === 'cv' ? 'CV' : 'Fit'}, ${sp.closed ? 'Closed' : 'Open'}): Choose [CV/Fit/Close/Reverse]:`,
          options: [
            { label: 'NURBS CV Mode', keyword: 'CV' },
            { label: 'Fit Mode', keyword: 'FIT' },
            { label: sp.closed ? 'Open' : 'Close', keyword: 'CLOSE' },
            { label: 'Reverse', keyword: 'REVERSE' },
          ],
          points: [],
          entityIds: [sp.id],
        },
      };
    }
    case 'REGION':
    case 'UNION':
    case 'SUBTRACT':
    case 'INTERSECT': {
      // Preserve explicit selection order (SUBTRACT: first selected = base, rest = cutters).
      const byId = new Map(doc.entities.filter((e) => selectedIds.has(e.id)).map((e) => [e.id, e]));
      const usable = [...selectedIds].filter((id) => {
        const e = byId.get(id);
        return e && !isEntityLocked(e, doc) && (cmd !== 'REGION' || e.type !== 'region') && isRegionOperand(e);
      });
      return { nextState: booleanSelectState(cmd, usable), selection: new Set(usable) };
    }
    case 'TXTEXP': {
      const targets = doc.entities.filter(
        (e) => selectedIds.has(e.id) && isEngravableText(e) && !isEntityLocked(e, doc),
      );
      if (targets.length === 0) return { nextState: null, logs: ['TXTEXP: Select text objects first.'] };
      const strokes: CadEntity[] = [];
      const rm = new Set<string>();
      const missing = new Set<string>();
      let blank = 0;
      let stacked = 0;
      for (const t of targets) {
        if (!isEngravableText(t)) continue;
        // Engrave what the drawing shows: field values and MTEXT formatting resolved.
        const shown = evaluateFieldText(t.type === 'arctext' ? t.text : t.fieldExpr || t.text, doc, t, { space: 'model' });
        const res = textToEngravingStrokes(t, shown, doc);
        if (res.stacked) {
          stacked++;
          continue;
        }
        if (res.missing.length > 0) {
          for (const ch of res.missing) missing.add(ch);
          continue;
        }
        if (res.strokes.length === 0) {
          blank++;
          continue;
        }
        rm.add(t.id);
        strokes.push(...res.strokes);
      }
      const logs = [];
      if (missing.size > 0) {
        const shown = [...missing].slice(0, 8).map((ch) => `"${ch}"`).join(', ');
        const more = missing.size > 8 ? historyPart(' and {count} more', { count: missing.size - 8 }) : '';
        logs.push(historyLine('TXTEXP: Kept text with unsupported characters ({chars}{more}). Edit those characters and retry.', { chars: shown, more }));
      }
      if (stacked) logs.push('TXTEXP: Kept MTEXT with a stacked fraction. Write the fraction on one line, such as 1/2, and retry.');
      if (blank) logs.push('TXTEXP: Kept blank text because it has no strokes to draw.');
      if (rm.size === 0) return { nextState: null, logs };
      logs.push(historyLineCount(rm.size,
        'TXTEXP: Converted 1 text object to {strokes}. The single-line font changes the appearance.',
        'TXTEXP: Converted {count} text objects to {strokes}. The single-line font changes the appearance.', {
          strokes: historyCount(strokes.length, '1 engraving stroke', '{count} engraving strokes'),
        }));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...strokes] }),
        pushUndo: true,
        selection: new Set(strokes.map((s) => s.id)),
        logs,
      };
    }
    case 'BURST': {
      const inserts = doc.entities.filter(
        (e) => selectedIds.has(e.id) && e.type === 'insert' && !isEntityLocked(e, doc),
      );
      if (inserts.length === 0) return { nextState: null, logs: ['BURST: Select one or more Block Inserts first.'] };
      const added: CadEntity[] = [];
      const rm = new Set<string>();
      for (const ins of inserts) {
        if (ins.type === 'insert') {
          rm.add(ins.id);
          added.push(...burstBlockInsert(ins, doc));
        }
      }
      const textCount = added.filter((e) => e.type === 'text' || e.type === 'mtext').length;
      const geomCount = added.length - textCount;
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...added] }),
        pushUndo: true,
        undoLabel: `Burst (${inserts.length} block${inserts.length === 1 ? '' : 's'})`,
        outcome: {
          cmd: 'BURST',
          summary: historyLine('Burst {blocks} into {objects} and {texts}.', {
            blocks: historyCount(inserts.length, '1 block', '{count} blocks'),
            objects: historyCount(geomCount, '1 object', '{count} objects'),
            texts: historyCount(textCount, '1 text', '{count} texts'),
          }),
          tone: 'success',
          scope: 'selection',
          changedIds: added.map((e) => e.id),
        },
        selection: new Set(added.filter((a) => isEntityVisible(a, doc)).map((a) => a.id)),
        logs: [historyLine('BURST: Burst {blocks} into {objects} preserving attribute text.', {
          blocks: historyCount(inserts.length, '1 block', '{count} blocks'),
          objects: historyCount(added.length, '1 object', '{count} objects'),
        })],
      };
    }
    case 'TCASE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['TCASE: Select TEXT, MTEXT, LEADER, ARCTEXT, or TABLE objects first.'] };
      return {
        nextState: {
          name: 'TCASE',
          step: 0,
          prompt: 'TCASE: Choose case transformation [Upper/Lower/Title/Sentence/Toggle]:',
          options: [
            { label: 'UPPERCASE', keyword: 'UPPER' },
            { label: 'lowercase', keyword: 'LOWER' },
            { label: 'Title Case', keyword: 'TITLE' },
            { label: 'Sentence case', keyword: 'SENTENCE' },
            { label: 'tOGGLE', keyword: 'TOGGLE' },
          ],
          points: [],
          entityIds: [...selectedIds],
        },
      };
    }
    case 'ARCTEXT': {
      const arc = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'arc' && isEntityVisible(e, doc));
      if (!arc || arc.type !== 'arc') {
        return {
          nextState: {
            name: 'ARCTEXT',
            step: 0,
            prompt: 'ARCTEXT: Click the arc to write along:',
            options: [],
            points: [],
            entityIds: [],
          },
        };
      }
      return {
        nextState: {
          name: 'ARCTEXT',
          step: 0,
          prompt: 'ARCTEXT: Type the text to place along the arc, then press Enter:',
          options: [],
          points: [],
          entityIds: [arc.id],
        },
        expectText: true,
      };
    }
    case 'SUPERHATCH':
      // One dialog for item (drawing blocks / symbol library / selected geometry), pattern and spacing.
      return { nextState: null, openDialog: 'superhatch' };
    case 'NCOPY': {
      const parent = doc.entities.find(
        (e) => selectedIds.has(e.id) && (e.type === 'insert' || e.type === 'xref'),
      );
      if (!parent || (parent.type !== 'insert' && parent.type !== 'xref')) {
        return { nextState: null, logs: ['NCOPY: Select a Block Insert or Xref first.'] };
      }
      let worldChildren: CadEntity[];
      if (parent.type === 'insert') {
        worldChildren = resolveDynamicInsertEntities(parent, doc, { applyLayerVisibility: false });
      } else {
        const m = matBlockTransform(parent.position, parent.rotation, parent.scaleX, parent.scaleY, { x: 0, y: 0 });
        worldChildren = parent.entities.map((c) => transformEntityByMatrix(c, m));
      }
      if (parent.clipPolygon && parent.clipPolygon.length >= 3) {
        worldChildren = clipEntitiesToPolygon(worldChildren, parent.clipPolygon, doc);
      }
      worldChildren = cloneEntitySetWithRemap(worldChildren, (c) => cloneEntity(c, false));
      if (worldChildren.length === 0) return { nextState: null, logs: ['NCOPY: No nested geometry found.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...worldChildren] }),
        pushUndo: true,
        selection: new Set(worldChildren.filter((c) => isEntityVisible(c, doc)).map((c) => c.id)),
        logs: [historyLineCount(worldChildren.length,
          'NCOPY: Copied 1 nested object in world coordinates into main drawing.', 'NCOPY: Copied {count} nested objects in world coordinates into main drawing.')],
      };
    }
    case 'QDIM': {
      const ids = [...selectedIds].filter((id) => doc.entities.some((e) => e.id === id && e.type !== 'dimension'));
      if (ids.length === 0) {
        return createVerbFirstPickState(
          'QDIM',
          'the objects to dimension (holes, lines, edges)',
          selectedIds.size > 0 ? 'QDIM: The selection holds only dimensions — pick the geometry to dimension.' : undefined,
        );
      }
      if (!qdimHasChain(doc, ids)) {
        // e.g. one circle selected: keep it and ask for more instead of a placement that cannot succeed.
        return createVerbFirstPickState(
          'QDIM',
          'more objects to chain (holes, lines, edges)',
          `QDIM: ${ids.length} object(s) give fewer than 2 positions to dimension between — pick more, then press Enter.`,
          ids,
        );
      }
      return { nextState: createQdimPlaceState(ids, doc), logs: ['QDIM: Move the cursor to place the chained dimensions (ghost preview), then click.'] };
    }
    case 'DIMSPACE': {
      // Pick order matters: the first picked dimension stays put.
      const dims = pickedOfType(doc, selectedIds, 'dimension');
      if (dims.length < 2) {
        return createVerbFirstPickState(
          'DIMSPACE',
          '2 or more parallel dimensions (the first one stays put)',
          selectedIds.size > 0 ? `DIMSPACE: ${dims.length} dimension(s) in the selection — pick at least 2.` : undefined,
          dims,
        );
      }
      const spacing = doc.dimStyle.textHeight * 2.5;
      const spaced = spaceDimensionsEvenly(doc, dims, spacing);
      const moved = dims.filter((id) => spaced.entities.find((e) => e.id === id) !== doc.entities.find((e) => e.id === id)).length;
      if (moved === 0) {
        return createVerbFirstPickState(
          'DIMSPACE',
          '2 or more parallel dimensions (the first one stays put)',
          'DIMSPACE: Nothing moved — the picked dimensions are not parallel to the first one, or are already evenly spaced. Pick parallel dimensions.',
          dims.slice(0, 1),
        );
      }
      return {
        nextState: null,
        docPatch: (d) => spaceDimensionsEvenly(d, dims, d.dimStyle.textHeight * 2.5),
        pushUndo: true,
        selection: new Set(dims),
        logs: [
          historyLineCount(moved, 'DIMSPACE: Moved 1 dimension to {spacing} apart from the first one{rest}.', 'DIMSPACE: Moved {count} dimensions to {spacing} apart from the first one{rest}.', {
            spacing: spacing.toFixed(doc.settings.precision),
            rest: moved < dims.length - 1 ? historyPart(' ({count} not parallel or already in place)', { count: dims.length - 1 - moved }) : '',
          }),
        ],
      };
    }
    case 'DIMINSPECT': {
      const dims = pickedOfType(doc, selectedIds, 'dimension');
      if (dims.length === 0) {
        return createVerbFirstPickState(
          'DIMINSPECT',
          'the dimension(s) the workshop must inspect',
          selectedIds.size > 0 ? 'DIMINSPECT: The selection has no dimension — pick the dimensions to mark.' : undefined,
        );
      }
      return { nextState: createDimInspectOptionsState(dims) };
    }
    case 'MLEADERALIGN': {
      const leaders = pickedOfType(doc, selectedIds, 'leader')
        .map((id) => doc.entities.find((e) => e.id === id))
        .filter((e): e is Extract<CadEntity, { type: 'leader' }> => e?.type === 'leader');
      if (leaders.length < 2) {
        return createVerbFirstPickState(
          'MLEADERALIGN',
          '2 or more leaders (balloon arrows)',
          selectedIds.size > 0 ? `MLEADERALIGN: ${leaders.length} leader(s) in the selection — pick at least 2.` : undefined,
          leaders.map((e) => e.id),
        );
      }
      const firstPts = leaders[0].points;
      const firstX = firstPts.length > 0 ? firstPts[firstPts.length - 1].x : 0;
      return {
        nextState: {
          name: 'MLEADERALIGN',
          step: 1,
          mode: 'ALIGNX',
          prompt: `MLEADERALIGN (${leaders.length} leaders): Click the vertical line to align the text ends to, or press Enter to use the first leader (X=${firstX.toFixed(doc.settings.precision)}):`,
          options: [{ label: `First leader (X=${firstX.toFixed(doc.settings.precision)})`, keyword: 'FIRST' }],
          points: [],
          entityIds: leaders.map((e) => e.id),
        },
      };
    }
    case 'GOTOURL': {
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null, logs: ['GOTOURL: Select an object first.'] };
      return {
        nextState: {
          name: 'GOTOURL',
          step: 0,
          prompt: `GOTOURL: Enter hyperlink URL for selected object (current: ${ent.url ?? 'none'}):`,
          options: [],
          points: [],
          entityIds: [ent.id],
        },
        expectText: true,
      };
    }

    // --- MULTI-STEP INTERACTIVE CANVAS COMMANDS ---
    case 'GRADIENT': {
      // Noun-first: fill the selected closed shapes at once, like HATCH. The same grouping as SuperHatch's
      // "fill selected": a shape inside another becomes its hole, duplicate outlines (a region over its
      // kept original) count once and overlapping cutouts merge — so the even-odd fill is never empty.
      const picked = doc.entities.filter(
        (e) => selectedIds.has(e.id) && !isEntityLocked(e, doc) && isRegionOperand(e),
      );
      const loops = normalizeFillLoops(groupSelectedFillAreas(picked).flat());
      if (loops.length > 0) {
        // Associative only where a loop is exactly one plain closed shape (regions are never sources).
        const plain = { ...doc, entities: picked.filter((e) => e.type !== 'region') };
        const assoc = matchLoopsToSources(plain, loops);
        const res = makeGradient(doc, loops, assoc, (doc.settings.gradientStyle ?? 'linear') as GradientEntity['gradientStyle'], picked.some((e) => e.type === 'region'));
        return { ...res, nextState: null, selection: new Set() };
      }
      return { nextState: gradientState(doc, (doc.settings.gradientStyle ?? 'linear') as string) };
    }
    case 'HELIX': // Alias accepted by direct command callers too.
    case 'SPIRAL':
      return {
        nextState: {
          name: 'SPIRAL',
          step: 0,
          prompt: spiralPrompt('SPIRAL: Click the centre point'),
          options: spiralOptions(),
          points: [],
        },
      };
    case 'SKETCH':
      return { nextState: sketchState(doc, [], 0) };
    case 'SPLINECV':
      return {
        nextState: {
          name: 'SPLINECV',
          step: 0,
          prompt: 'SPLINECV (control-point spline: the curve is pulled towards the points but does not pass through them): Click the first control point:',
          options: [{ label: 'Close', keyword: 'C' }],
          points: [],
        },
      };
    case 'ELLIPSEARC':
      return {
        nextState: {
          name: 'ELLIPSEARC',
          step: 0,
          prompt: 'ELLIPSEARC (part of an ellipse) step 1 of 5: Click the centre:',
          options: [],
          points: [],
        },
      };
    case 'BLEND':
      return {
        nextState: {
          name: 'BLEND',
          step: 0,
          prompt: blendPrompt(0, false),
          options: blendOptions(false),
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };
    case 'BREAKATPOINT': {
      const visibleSel = doc.entities.filter((e) => selectedIds.has(e.id) && isEntityVisible(e, doc));
      const pickState = (): ActiveCommandState => ({
        name: 'BREAKATPOINT',
        step: 0,
        prompt: 'BREAKATPOINT: Select object to split:',
        options: [],
        points: [],
        entityIds: [],
      });
      if (visibleSel.length > 1) {
        return {
          nextState: pickState(),
          selection: new Set(),
          logs: ['BREAKATPOINT: Select one object at a time — click the object to split.'],
        };
      }
      if (visibleSel.length === 1) {
        const ent = visibleSel[0];
        if (isEntityLocked(ent, doc)) {
          const split = splitLocked(doc, [ent]);
          const line = lockedRefusalLine('BREAKATPOINT', split);
          return {
            nextState: pickState(),
            selection: new Set(),
            logs: [line],
            outcome: { cmd: 'BREAKATPOINT', summary: line, tone: 'warn', zero: true, persistent: false, lockedLayers: [...split.layers] },
          };
        }
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(ent.id))) {
          return { nextState: null, logs: ['BREAKATPOINT: Parametric FIX constraint prevents breaking anchored object.'] };
        }
        const isClosedConic =
          ent.type === 'circle' ||
          (ent.type === 'ellipse' &&
            (ent.startAngle === undefined ||
              ent.endAngle === undefined ||
              Math.abs(ent.endAngle - ent.startAngle) >= Math.PI * 2 - 1e-4));
        if (isClosedConic) {
          return {
            nextState: pickState(),
            selection: new Set(),
            logs: ['BREAKATPOINT: Closed circles and full ellipses cannot be split at a single point. Use BREAK with two points.'],
          };
        }
        const canSplit =
          ent.type === 'line' ||
          ent.type === 'arc' ||
          ent.type === 'polyline' ||
          ent.type === 'spline' ||
          ent.type === 'ellipse';
        if (!canSplit) {
          return {
            nextState: pickState(),
            selection: new Set(),
            logs: ['BREAKATPOINT: Selected object cannot be split — click a line, polyline, arc, ellipse arc, or spline.'],
          };
        }
        return {
          nextState: {
            name: 'BREAKATPOINT',
            step: 1,
            prompt: 'BREAKATPOINT: Specify split point:',
            options: [],
            points: [],
            entityIds: [ent.id],
          },
          selection: new Set([ent.id]),
        };
      }
      return { nextState: pickState() };
    }
    case 'DIMJOGGED': {
      // Noun-first: a preselected circle/arc is the one dimensioned; the click only marks the rim point.
      const pre = [...selectedIds]
        .map((id) => doc.entities.find((e) => e.id === id))
        .find((e) => (e?.type === 'circle' || e?.type === 'arc') && isEntityVisible(e, doc));
      return {
        nextState: {
          name: 'DIMJOGGED',
          step: 0,
          prompt: pre ? `DIMJOGGED: Click a point on the selected ${pre.type}'s rim:` : 'DIMJOGGED: Pick a Circle or Arc:',
          options: [],
          points: [],
          entityIds: pre ? [pre.id] : [],
        },
      };
    }
    case 'DIMBREAK': {
      // Manual placement keeps its first target; automatic placement uses the whole selection.
      const preAll = doc.entities.filter((e) => selectedIds.has(e.id) && e.type === 'dimension' && isEntityVisible(e, doc) && !isEntityLocked(e, doc)).map((e) => e.id);
      const pre = preAll[0];
      const da = paramLang() === 'da';
      if (!pre && doc.entities.some((e) => selectedIds.has(e.id) && e.type === 'dimension')) {
        return { nextState: null, logs: ['DIMBREAK: The selected dimensions are hidden or on locked/frozen layers. Show or unlock their layers in the Layers panel first.'] };
      }
      return {
        nextState: {
          name: 'DIMBREAK',
          step: 0,
          prompt: pre
            ? (da ? `DIMBREAK: Automatisk ved krydsninger på ${preAll.length} ${preAll.length === 1 ? 'valgt' : 'valgte'} mål, eller klik på det første måls linje for et manuelt brud:` : `DIMBREAK: Automatically break crossings on ${preAll.length} selected dimension${preAll.length === 1 ? '' : 's'}, or click the first dimension line for a manual gap:`)
            : (da ? 'DIMBREAK: Automatisk ved krydsninger på alle synlige mål, eller klik på en mållinje for et manuelt brud:' : 'DIMBREAK: Automatically break crossings on all visible dimensions, or click a dimension line for a manual gap:'),
          options: [
            { label: pre ? (da ? `Automatisk · ${preAll.length} ${preAll.length === 1 ? 'valgt' : 'valgte'} mål` : `Automatic · ${preAll.length} selected dimension${preAll.length === 1 ? '' : 's'}`) : (da ? 'Automatisk · alle synlige mål' : 'Automatic · all visible dimensions'), keyword: 'AUTO' },
            { label: da ? 'Annuller' : 'Cancel', keyword: 'CANCEL' },
          ],
          points: [],
          ...(pre ? { entityIds: preAll } : {}),
        },
      };
    }
    case 'LASSO':
      return {
        nextState: {
          name: 'LASSO',
          step: 0,
          mode: 'crossing',
          prompt: 'LASSO (Crossing): Click vertices of selection lasso or [Window/Crossing] (Enter to apply):',
          options: [
            { label: 'Window', keyword: 'WINDOW' },
            { label: 'Crossing', keyword: 'CROSSING' },
            { label: 'Apply Selection', keyword: 'DONE' },
          ],
          points: [],
        },
      };
    case 'FENCE':
      return {
        nextState: {
          name: 'FENCE',
          step: 0,
          prompt: 'FENCE: Click vertices of selection fence (Enter to apply):',
          options: [{ label: 'Apply Selection', keyword: 'DONE' }],
          points: [],
        },
      };

    default:
      return null;
  }
}

/** Rectangular clip boundary aligned with the active UCS (xclip-drejet-ucs). Null when corners coincide on either axis. */
function clipRectPolygon(p1: Point2D, p2: Point2D, ucs?: UcsState | null): Point2D[] | null {
  const rot = ucsRotation(ucs);
  if (rot === 0) {
    if (Math.abs(p2.x - p1.x) < 1e-6 || Math.abs(p2.y - p1.y) < 1e-6) return null;
    return [
      { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y) },
      { x: Math.max(p1.x, p2.x), y: Math.min(p1.y, p2.y) },
      { x: Math.max(p1.x, p2.x), y: Math.max(p1.y, p2.y) },
      { x: Math.min(p1.x, p2.x), y: Math.max(p1.y, p2.y) },
    ];
  }
  const ox = ucs?.origin.x ?? 0;
  const oy = ucs?.origin.y ?? 0;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const toLocal = (p: Point2D) => {
    const dx = p.x - ox;
    const dy = p.y - oy;
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
  };
  const toW = (u: Point2D) => ({ x: ox + u.x * c - u.y * s, y: oy + u.x * s + u.y * c });
  const u1 = toLocal(p1);
  const u2 = toLocal(p2);
  if (Math.abs(u2.x - u1.x) < 1e-6 || Math.abs(u2.y - u1.y) < 1e-6) return null;
  const minX = Math.min(u1.x, u2.x);
  const maxX = Math.max(u1.x, u2.x);
  const minY = Math.min(u1.y, u2.y);
  const maxY = Math.max(u1.y, u2.y);
  return [
    toW({ x: minX, y: minY }),
    toW({ x: maxX, y: minY }),
    toW({ x: maxX, y: maxY }),
    toW({ x: minX, y: maxY }),
  ];
}

function clipOppositeCornerState(state: ActiveCommandState, pt: Point2D, target?: CadEntity): ActiveCommandState {
  return {
    ...state,
    mode: undefined,
    step: 1,
    points: [pt],
    basePoint: pt,
    options: [],
    prompt: target
      ? historyLine('{cmd} ({target}): Pick opposite corner of rectangular clip boundary:', { cmd: state.name, target: clipTargetLabel(target) })
      : `${state.name}: Pick opposite corner of rectangular clip boundary:`,
  };
}

/** XCLIP polygon: the next corner (blok-beskaering-01). Enter or Close applies it from 3 corners. */
function clipPolygonState(state: ActiveCommandState, points: Point2D[], target?: CadEntity): ActiveCommandState {
  const options = [
    ...(points.length ? [{ label: 'Undo', labelDa: 'Fortryd', keyword: 'U' }] : []),
    ...(points.length >= 3 ? [{ label: 'Close', labelDa: 'Luk', keyword: 'C' }] : []),
  ];
  return {
    ...state,
    mode: 'POLY',
    points,
    basePoint: points[points.length - 1] ?? null,
    options,
    prompt: points.length === 0
      ? (target
        ? historyLine('{cmd} ({target}): Click the first corner of the clip polygon:', { cmd: state.name, target: clipTargetLabel(target) })
        : `${state.name}: Click the first corner of the clip polygon:`)
      : `${state.name}: Click the next corner of the clip polygon (${points.length} so far), or [${options.map((o) => o.label).join('/')}]:`,
  };
}

/** XCLIP: the new boundary on the block, Xref or image, as one Undo step. */
function applyClipBoundary(state: ActiveCommandState, poly: readonly Point2D[], log: string): CommandActionResult {
  const targetId = state.entityIds?.[0];
  const boundary = poly.map((p) => ({ x: p.x, y: p.y }));
  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      entities: d.entities.map((e) => {
        if (e.id !== targetId) return e;
        if (e.type === 'xref') return clipXrefEntity(e, boundary);
        if (e.type === 'image') return clipImageEntity(e, boundary);
        if (e.type === 'insert') return withInsertClip(e, boundary);
        return e;
      }),
    }),
    pushUndo: true,
    logs: [log],
  };
}

export function tryHandleV3CommandPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
  pointMeta?: CommandPointMeta,
): CommandActionResult | null {
  switch (state.name) {
    case 'DELCONSTRAINT': {
      if (state.step !== 0) return { nextState: state };
      const constrained = new Set((doc.constraints ?? []).flatMap((c) => c.entityIds));
      const hit = pickBestEntity(doc, pt, pickTol, (e) => constrained.has(e.id));
      if (!hit) {
        return {
          nextState: state,
          logs: ['DELCONSTRAINT: Click an object that has constraints.'],
        };
      }
      const cur = new Set(state.entityIds ?? []);
      if (cur.has(hit.id)) cur.delete(hit.id);
      else cur.add(hit.id);
      const ids = [...cur];
      const pickedSet = new Set(ids);
      const affected = (doc.constraints ?? []).filter((c) => c.entityIds.some((id) => pickedSet.has(id))).length;
      return { nextState: delConstraintPickState(doc.constraints?.length ?? 0, ids, affected), selection: pickedSet };
    }
    case 'GRADIENT': {
      const area = detectFillArea(doc, pt);
      const style = (doc.settings.gradientStyle ?? (state.mode as GradientEntity['gradientStyle'])) || 'linear';
      if (!area.loops) {
        const unit = doc.settings.units || 'mm';
        const roomGaps = area.roomGaps ?? [];
        const gapStr = area.measuredGap != null ? formatGapDistance(area.measuredGap, unit) : '';
        const gapText = gapStr ? ` (~${gapStr})` : '';
        const hasGaps = roomGaps.length > 0 || area.leakPoints.length > 0;
        const summary = hasGaps
          ? area.canAutoBridge
            ? roomGaps.length > 1 && gapStr
              ? historyLine('Boundary is open ({count} gaps, max {gap}) — gaps marked on canvas.', {
                  count: roomGaps.length,
                  gap: gapStr,
                })
              : historyLine('Boundary is open{gap} — gap marked on canvas.', { gap: gapText })
            : historyLine('Open gap{gap} is too wide to bridge automatically — close the opening first.', {
                gap: gapText,
              })
          : 'GRADIENT: No closed area around that point.';
        const logLine = hasGaps
          ? area.canAutoBridge
            ? roomGaps.length > 1 && gapStr
              ? historyLine('GRADIENT: Boundary is open ({count} gaps, max {gap}) — gaps marked on canvas.', {
                  count: roomGaps.length,
                  gap: gapStr,
                })
              : historyLine('GRADIENT: Boundary is open{gap} — gap marked on canvas.', { gap: gapText })
            : historyLine('GRADIENT: Open gap{gap} is too wide to bridge automatically — close the opening first.', {
                gap: gapText,
              })
          : 'GRADIENT: No closed area around that point.';
        const markerPts = roomGaps.length > 0 ? roomGaps.map((g) => g.point) : area.leakPoints.slice(0, 12);
        return {
          nextState: state,
          logs: [logLine],
          outcome: {
            cmd: 'GRADIENT',
            summary,
            tone: 'warn',
            zero: true,
            persistent: markerPts.length > 0,
            gapPoints: markerPts,
            boundaryGaps: roomGaps,
            hatchGapRepair: {
              command: 'GRADIENT',
              point: pt,
              measuredGap: area.measuredGap ?? null,
              suggestedTol: area.suggestedTol ?? null,
              canAutoBridge: Boolean(area.canAutoBridge),
              gaps: roomGaps,
              gradientStyle: style,
            },
          },
        };
      }
      // The shared Hatch & Gradient dialog may have changed the style while the command was running.
      const res = makeGradient(doc, area.loops, area.associativeIds, style, area.fromRegion, area.associativeLoopGroups);
      return { ...res, nextState: state };
    }

    case 'SUBTRACT': {
      if (state.mode !== 'PICK_BASE') return null;
      const hit = pickBestEntity(doc, pt, pickTol, (e) => !isEntityLocked(e, doc) && isRegionOperand(e));
      if (!hit) {
        return { nextState: state, logs: ['SUBTRACT: No closed shape there — click the edge of the shape to cut FROM.'] };
      }
      const next = { ...state, mode: 'SELECT', entityIds: [hit.id] };
      return { nextState: { ...next, prompt: booleanSelectPrompt('SUBTRACT', 1, 'SELECT', Boolean(state.keepBooleanSources)) }, selection: new Set([hit.id]) };
    }

    case 'SUPERHATCH': {
      if (state.mode !== 'FILL') return null;
      const payload = shPayload(state);
      if (!payload) return { nextState: null };
      const area = detectFillArea(doc, pt);
      if (!area.loops) {
        // Clicking a closed shape's edge also works.
        const hit = pickBestEntity(doc, pt, pickTol, isRegionOperand);
        // Same islands as a click inside: closed shapes within the clicked outline stay empty.
        const loops = hit ? fillAreaOfShape(doc, hit, pt) : null;
        if (!loops) return { nextState: state, logs: ['SUPERHATCH: No closed area around that point — click inside a closed shape.'] };
        const res = applySuperHatchFill(doc, loops, payload.opts, payload.pending);
        return { ...res, nextState: res.docPatch ? createSuperHatchFillState(doc, payload.opts, payload.pending, state.step + 1) : state };
      }
      const res = applySuperHatchFill(doc, area.loops, payload.opts, payload.pending);
      return { ...res, nextState: res.docPatch ? createSuperHatchFillState(doc, payload.opts, payload.pending, state.step + 1) : state };
    }

    case 'SPIRAL': {
      // A click while the turns prompt is open leaves that prompt (the click is the next point).
      if (state.mode === 'TURNS') state = { ...state, mode: undefined, options: spiralOptions() };
      if (state.step === 0) {
        const next = { ...state, step: 1, points: [pt], basePoint: pt };
        return { nextState: { ...next, prompt: spiralStepPrompt(next) } };
      }
      if (state.step === 1) {
        const r1 = Math.max(1e-6, dist(state.points[0], pt));
        const next = { ...state, step: 2, points: [...state.points, pt], numbers: [r1] };
        return { nextState: { ...next, prompt: spiralStepPrompt(next) } };
      }
      const r1 = state.numbers?.[0] ?? 10;
      return makeSpiral(doc, state.points[0], r1, Math.max(1e-6, dist(state.points[0], pt)));
    }

    case 'SKETCH': {
      // Click-by-click fallback (drags are handled as freehand strokes).
      const pts = [...state.points, pt];
      return { nextState: sketchState(doc, pts, state.step ?? 0) };
    }

    case 'SPLINECV':
    case 'LASSO':
    case 'FENCE':
      return {
        nextState: {
          ...state,
          points: [...state.points, pt],
          basePoint: pt,
          prompt: `${state.name}: ${state.points.length + 1} point(s) — pick next point or press Enter:`,
        },
      };

    case 'ELLIPSEARC': {
      if (state.step < 4) {
        const nextPts = [...state.points, pt];
        if (state.step === 1 && dist(nextPts[0], pt) < 1e-9) return { nextState: state, logs: ['ELLIPSEARC: The axis end must differ from the centre.'] };
        return {
          nextState: { ...state, step: state.step + 1, points: nextPts, basePoint: nextPts[0], prompt: ELLIPSEARC_PROMPTS[state.step + 1] },
        };
      }
      const arc = buildEllipseArc(doc, state.points, pt);
      if (!arc) return { nextState: state, logs: ['ELLIPSEARC: Could not build the arc. Pick a different end point.'] };
      const ent = { ...arc, layer: curveLayer(doc) };
      return {
        nextState: null,
        docPatch: (d) => appendCurve(d, ent),
        pushUndo: true,
        logs: ['ELLIPSEARC: Created elliptical arc.'],
      };
    }

    case 'BLEND': {
      const hit = nearestOpenCurve(doc, pt, pickTol * 2);
      if (!hit) {
        const anyHit = doc.entities.some((e) => isEntityVisible(e, doc) && entityDistanceToPoint(e, pt, doc) <= pickTol * 2);
        return {
          nextState: state,
          logs: [anyHit ? 'BLEND: That object is not an open curve — pick a Line, Arc, open Polyline or Spline near its end.' : 'BLEND: No curve found at click point.'],
        };
      }
      if (!getEndpointAndTangent(hit.e, pt)) {
        return { nextState: state, logs: ['BLEND: That curve is closed — pick an open Line, Arc, open Polyline or Spline near its end.'] };
      }
      if (state.step === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            clickPoints: [pt],
            prompt: blendPrompt(1, state.mode === 'JOIN'),
          },
        };
      }
      const first = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      if (!first) return { nextState: null };
      const endA = getEndpointAndTangent(first, state.clickPoints?.[0] ?? pt);
      const endB = getEndpointAndTangent(hit.e, pt);
      if (endA && endB && dist(endA.point, endB.point) < 1e-9) {
        return {
          nextState: state,
          logs: ['BLEND: That is the same end as the first pick — click near the end of the OTHER curve (or the other end).'],
        };
      }
      const ent = blendSpline(doc, first, state.clickPoints?.[0] ?? pt, hit.e, pt);
      if (!ent) return { nextState: state, logs: ['BLEND: Both objects must be open curves (Line, Arc, open Polyline, or Spline).'] };
      if (state.mode === 'JOIN') {
        const width = blendSourceWidth(first);
        const secondWidth = blendSourceWidth(hit.e);
        if (Math.abs(width - secondWidth) > 1e-9 * Math.max(width, secondWidth)) {
          return {
            nextState: state,
            logs: ['BLEND: A joined polyline needs the same width on both source curves. Pick a matching curve or switch to Blend spline only to keep both source widths.'],
          };
        }
        return joinBlendedCurves(first, ent, hit.e, width) ?? {
          nextState: state,
          logs: ['BLEND: Could not join these ends into one polyline. Pick another end or switch the result back to a blend spline.'],
        };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [historyLine('BLEND: Created a smooth (tangent) blend spline between the two curves on layer {layer}.', { layer: ent.layer })],
      };
    }

    case 'BREAKATPOINT': {
      const isClosedConic = (ent: CadEntity) =>
        ent.type === 'circle' ||
        (ent.type === 'ellipse' &&
          (ent.startAngle === undefined ||
            ent.endAngle === undefined ||
            Math.abs(ent.endAngle - ent.startAngle) >= Math.PI * 2 - 1e-4));
      const canSplit = (ent: CadEntity) =>
        ent.type === 'line' ||
        ent.type === 'arc' ||
        ent.type === 'polyline' ||
        ent.type === 'spline' ||
        (ent.type === 'ellipse' && !isClosedConic(ent));
      if (!state.entityIds || state.entityIds.length === 0) {
        const hit = doc.entities
          .filter((e) => isEntityVisible(e, doc))
          .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
          .sort((a, b) => a.d - b.d)[0];
        if (!hit || hit.d > pickTol * 2) {
          return { nextState: state, logs: ['BREAKATPOINT: No object at click point — click a line, polyline, arc, ellipse arc, or spline.'] };
        }
        if (isEntityLocked(hit.e, doc)) {
          const split = splitLocked(doc, [hit.e]);
          const line = lockedRefusalLine('BREAKATPOINT', split);
          return {
            nextState: state,
            logs: [line],
            outcome: { cmd: 'BREAKATPOINT', summary: line, tone: 'warn', zero: true, persistent: false, lockedLayers: [...split.layers] },
          };
        }
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.e.id))) {
          return { nextState: null, logs: ['BREAKATPOINT: Parametric FIX constraint prevents breaking anchored object.'] };
        }
        if (isClosedConic(hit.e)) {
          return {
            nextState: state,
            logs: ['BREAKATPOINT: Closed circles and full ellipses cannot be split at a single point. Use BREAK with two points.'],
          };
        }
        if (!canSplit(hit.e)) {
          return {
            nextState: state,
            logs: ['BREAKATPOINT: Selected object cannot be split — click a line, polyline, arc, ellipse arc, or spline.'],
          };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            prompt: 'BREAKATPOINT: Specify split point:',
          },
          selection: new Set([hit.e.id]),
        };
      }
      const target = doc.entities.find((e) => e.id === state.entityIds![0]);
      if (!target || !isEntityVisible(target, doc)) return { nextState: null };
      if (isEntityLocked(target, doc)) {
        const split = splitLocked(doc, [target]);
        const line = lockedRefusalLine('BREAKATPOINT', split);
        return {
          nextState: null,
          logs: [line],
          outcome: { cmd: 'BREAKATPOINT', summary: line, tone: 'warn', zero: true, persistent: true, lockedLayers: [...split.layers] },
        };
      }
      if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(target.id))) {
        return { nextState: null, logs: ['BREAKATPOINT: Parametric FIX constraint prevents breaking anchored object.'] };
      }
      const offTol = pointMeta?.typedPoint ? 1e-2 : pickTol * 1.5;
      if (entityDistanceToPoint(target, pt, doc) > offTol) {
        return {
          nextState: state,
          logs: ['BREAKATPOINT: Split point is outside the selected object — pick a point on the object.'],
        };
      }
      const parts = breakEntityAtPoints(target, pt, pt);
      const isClosedCurve = (target.type === 'polyline' || target.type === 'spline') && Boolean(target.closed);
      if (!isClosedCurve && (!parts || parts.length < 2)) {
        return {
          nextState: state,
          logs: ['BREAKATPOINT: Pick a point between the endpoints of the object.'],
        };
      }
      if (!parts || parts.length === 0) {
        return { nextState: state, logs: ['BREAKATPOINT: Could not split selected object at that point.'] };
      }
      const { next, removed, detached } = prepareSplitTransfer(doc, target, parts, resolveSplitPair);
      return {
        nextState: null,
        docPatch: d => d === doc ? next : prepareSplitTransfer(d, target, parts, resolveSplitPair).next,
        pushUndo: true,
        selection: new Set(),
        logs: [historyLineCount(parts.length, 'BREAKATPOINT: Split {type} into 1 segment.', 'BREAKATPOINT: Split {type} into {count} segments.', { type: target.type.toUpperCase() }), ...splitWarnings(removed, detached)],
      };
    }

    case 'DIMJOGGED': {
      if (state.step === 0) {
        const preId = state.entityIds?.[0];
        if (preId) {
          const hit = doc.entities
            .filter((e) => isEntityVisible(e, doc) && (e.type === 'circle' || e.type === 'arc') && e.id === preId)
            .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
            .sort((a, b) => a.d - b.d)[0];
          if (!hit || hit.d > pickTol * 2.5 || (hit.e.type !== 'circle' && hit.e.type !== 'arc')) {
            return {
              nextState: state,
              logs: ['DIMJOGGED: Click on the rim of the selected circle/arc (Esc to start over and pick another).'],
            };
          }
          const rimAng = angleBetweenPoints(hit.e.center, pt);
          const rimPt = {
            x: hit.e.center.x + hit.e.radius * Math.cos(rimAng),
            y: hit.e.center.y + hit.e.radius * Math.sin(rimAng),
          };
          return {
            nextState: {
              ...state,
              step: 1,
              entityIds: [hit.e.id],
              points: [hit.e.center, rimPt],
              prompt: 'DIMJOGGED: Specify jogged override center location:',
            },
          };
        }
        const pick = pickCurveTarget(doc, pt, pickTol * 2.5);
        if (pick.kind !== 'curve') {
          return {
            nextState: state,
            logs: ['DIMJOGGED: Pick a Circle or Arc.'],
          };
        }
        const t = pick.target;
        const rimAng = angleBetweenPoints(t.center, pt);
        const rimPt = { x: t.center.x + t.radius * Math.cos(rimAng), y: t.center.y + t.radius * Math.sin(rimAng) };
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: t.entityId ? [t.entityId] : [],
            numbers: t.segment !== undefined ? [t.segment] : undefined,
            points: [t.center, rimPt],
            prompt: 'DIMJOGGED: Specify jogged override center location:',
          },
        };
      }
      if (state.step === 1) {
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, pt],
            prompt: 'DIMJOGGED: Specify dimension text location:',
          },
        };
      }
      const [center, rim, jogCenter] = state.points;
      const rawDim = createJoggedRadiusDim(doc, center, rim, jogCenter, pt);
      const styled: DimensionEntity = {
        ...rawDim,
        layer: annotationLayerFor(doc, 'dim'),
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const entityId = state.entityIds?.[0];
      const seg = state.numbers?.[0];
      const dim = entityId && seg !== undefined
        ? { ...styled, ...polylineSegmentRefs(entityId, seg, 'radial', angleBetweenPoints(styled.p1, styled.p2)) }
        : entityId
          ? bindDimensionAssociations(styled, doc, 1e-2, entityId)
          : styled;
      const blocked = unusableLayerMessage(doc, [dim.layer], 'DIMJOGGED');
      if (blocked) return { nextState: state, logs: [blocked] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, dim] }),
        pushUndo: true,
        logs: ['DIMJOGGED: Created associative jogged radius dimension.', ...dimLayerNote(doc, state.name, dim.layer)],
        ...((o) => (o ? { outcome: o } : {}))(dimLayerOutcome(doc, state.name, dim.layer)),
      };
    }

    case 'DIMBREAK': {
      // Prefer the dimension whose *dimension line* is nearest: at a crossing, another dimension's extension
      // line is often just as close and used to steal the break (RAPPORT 2.3 / §4).
      const onlyId = state.entityIds?.[0];
      const dims = doc.entities.filter(
        (e): e is DimensionEntity => isEntityVisible(e, doc) && !isEntityLocked(e, doc) && e.type === 'dimension' && (!onlyId || e.id === onlyId),
      );
      const lineDist = (e: DimensionEntity) => {
        const g = computeDimensionGeometry(e, doc);
        return g.arc ? closestPointOnArc(pt, g.arc).dist : distPointToSegment(pt, g.dimLineStart, g.dimLineEnd);
      };
      const byLine = dims.map((e) => ({ e, d: lineDist(e) })).sort((a, b) => a.d - b.d)[0];
      const hit =
        byLine && byLine.d <= pickTol * 3
          ? byLine
          : dims.map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) })).sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 3) return { nextState: state, logs: ['DIMBREAK: Click on the dimension line where the gap should go.'] };
      return {
        nextState: null,
        docPatch: (d) => addDimensionBreak(d, hit.e.id, pt),
        pushUndo: true,
        logs: ['DIMBREAK: Added break gap on dimension line.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP': {
      const targetId = state.entityIds?.[0];
      const target = doc.entities.find((e) => e.id === targetId);
      if (state.mode === 'EXISTING') {
        return {
          nextState: state,
          logs: [historyLine('{cmd}: {target} already has a clip — choose New boundary, Off/On, Delete, or press Esc.', {
            cmd: state.name,
            target: target ? clipTargetLabel(target) : historyPart('this object'),
          })],
        };
      }
      // Polygonal boundary (blok-beskaering-01): one click per corner, Enter or Close applies it.
      if (state.mode === 'POLY') return { nextState: clipPolygonState(state, [...state.points, pt], target) };
      if (state.step === 0) {
        return {
          nextState: clipOppositeCornerState(state, pt, target),
        };
      }
      const poly = clipRectPolygon(state.points[0], pt, doc.ucs);
      if (!poly) {
        return {
          nextState: state,
          logs: [historyLine('{cmd}: Corners are too close — pick the opposite corner further away.', { cmd: state.name })],
        };
      }
      return applyClipBoundary(state, poly, historyLine('{cmd}: Applied rectangular clip boundary.', { cmd: state.name }));
    }

    default: {
      // Direct interactive geometric constraints (GC*)
      const gcSpec = DIRECT_GEOM_CONSTRAINTS[state.name];
      if (gcSpec) {
        const prevIds = state.entityIds ?? [];
        const prevEnts = prevIds
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const slotIdx = prevEnts.length;
        const hit = pickBestEntity(
          doc,
          pt,
          pickTol,
          (e) => !isEntityLocked(e, doc) && isEntityCompatibleForConstraint(gcSpec.kind, e, slotIdx, prevEnts),
        );
        if (!hit) {
          return {
            nextState: state,
            logs: [
              ellipseUnderCursor(doc, pt, pickTol)
                ? paramMsg('gcEllipseClicked', { cmd: state.name })
                : paramMsg('gcNeedCompatible', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
            ],
          };
        }
        if (gcSpec.arity === 1) {
          const c = buildGeomConstraintForSingle(gcSpec.kind, hit, pt, pickTol * 1.5);
          const res = applyDirectConstraintPatch(doc, [c]);
          if (res.rolledBack) {
            const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { next: state });
            return { nextState: resolve ?? state, logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
          }
          return {
            nextState: {
              ...state,
              step: 0,
              entityIds: [],
              clickPoints: [],
              // After the first edge, the "selection does not show which edge" prompt has done its job.
              prompt: gcSpec.kind === 'fix' ? state.prompt : paramMsg('gcClickOne', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
            },
            docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
            pushUndo: true,
            logs: [paramMsg('gcAppliedNext', { cmd: state.name, label: constraintKindName(gcSpec.kind) })],
          };
        }
        const ids = [...prevIds, hit.id];
        const clicks = [...(state.clickPoints ?? []), pt];
        // Two edges of one figure (a rectangle's top and bottom) are two different edges, not the same object twice.
        const firstClick = state.clickPoints?.[0];
        const otherEdgeOfSame = ids.length === 2 && ids[0] === ids[1] && SAME_FIGURE_EDGE_RULES.has(gcSpec.kind) &&
          hit.type === 'polyline' && firstClick !== undefined &&
          closestPolylineEdgeIndices(hit, firstClick)?.[0] !== closestPolylineEdgeIndices(hit, pt)?.[0];
        if (ids.length === 1) {
          return {
            nextState: {
              ...state,
              step: 1,
              entityIds: ids,
              clickPoints: clicks,
              prompt: paramMsg('gcSecond', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
            },
          };
        }
        if (ids[0] === ids[1] && gcSpec.arity >= 2 && !otherEdgeOfSame) {
          return {
            nextState: state,
            logs: [paramMsg(ellipseUnderCursor(doc, pt, pickTol) ? 'gcEllipseClicked' : 'gcDistinct', { cmd: state.name })],
          };
        }
        if (gcSpec.arity === 3 && ids.length === 2) {
          return {
            nextState: {
              ...state,
              step: 2,
              entityIds: ids,
              clickPoints: clicks,
              prompt: paramMsg('gcAxis', { cmd: state.name }),
              options: [{ label: paramMsg('gcMidAxis'), keyword: 'MID' }],
            },
          };
        }
        const e1 = doc.entities.find((e) => e.id === ids[0]);
        const e2 = doc.entities.find((e) => e.id === ids[1]);
        if (!e1 || !e2) return { nextState: null };
        const picked = applyConcentricKeepingOutlines(doc, buildGeomConstraintForPair(gcSpec.kind, e1, e2, clicks[0], clicks[1], ids[2]));
        const { res, c } = picked;
        if (res.rolledBack) {
          const restart: ActiveCommandState = { ...state, step: 0, entityIds: [], clickPoints: [], options: [], prompt: paramMsg('gcFirst', { cmd: state.name, label: constraintKindName(gcSpec.kind) }) };
          const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { next: restart });
          return {
            nextState: resolve ?? restart,
            logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`],
          };
        }
        return {
          nextState: {
            ...state,
            step: 0,
            entityIds: [],
            clickPoints: [],
            options: [],
            prompt: paramMsg('gcNext', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
          },
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [
            paramMsg('gcApplied', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
            ...(picked.swapped ? [paramMsg('gcConcentricKept', { cmd: state.name })] : []),
            ...circleCentreJoinLogs(state.name, c, e1, e2),
          ],
        };
      }

      // Direct interactive dimensional constraints (DC*)
      const dcSpec = DIRECT_DIM_CONSTRAINTS[state.name];
      if (dcSpec) {
        const prec = doc.settings.precision;
        // A selected polyline proposes its overall span. A canvas click replaces that proposal with a
        // fresh first pick. Discard both the span indices and its default value, even on a missed click.
        if (state.dimFigurePart && state.mode === 'PICK_OR_VALUE') {
          state = {
            ...state, step: 0, mode: 'PICK', dimFigurePart: undefined, entityIds: [], clickPoints: [],
            numbers: [], options: [], prompt: paramMsg('dcFirst', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
          };
        }
        const prevIds = state.entityIds ?? [];
        const prevEnts = prevIds
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const slotIdx = prevEnts.length;
        const radial = dcSpec.kind === 'radius' || dcSpec.kind === 'diameter';
        const hasArcSegment = (e: CadEntity) => e.type === 'polyline' && e.vertices.some((_, k) => polylineSegmentArc(e, k) !== null);
        const hit = pickBestEntity(
          doc,
          pt,
          pickTol,
          (e) => !isEntityLocked(e, doc) &&
            (isEntityCompatibleForConstraint(dcSpec.kind, e, slotIdx, prevEnts) || (radial && hasArcSegment(e))),
          false, radial,
        ) ?? (dcSpec.kind === 'horizontalDist' || dcSpec.kind === 'verticalDist'
          ? roundCentreAt(doc, pt, pickTol, (e) => isEntityCompatibleForConstraint(dcSpec.kind, e, slotIdx, prevEnts))
          : null);
        if (hit && !radial && !prevIds.length && hit.type === 'arc' && isRoundCentreClick(hit, pt, pickTol)) {
          // The centre of an arc is a point, not the arc's own width or height: measure from it to a second object.
          return {
            nextState: {
              ...state,
              step: 1,
              mode: 'PICK',
              entityIds: [hit.id],
              clickPoints: [hit.center],
              numbers: [],
              options: [],
              prompt: paramMsg('dcSecond', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
            },
          };
        }
        if (hit && radial && hit.type === 'polyline') {
          // Only the curved segment of a polyline has a radius: a straight one gets a clear way on, nothing else.
          const pair = closestPolylineEdgeIndices(hit, pt);
          const arc = pair ? polylineSegmentArc(hit, pair[0]) : null;
          if (!arc) {
            return {
              nextState: state,
              logs: [paramMsg('dcCurvedSegment', { cmd: state.name, label: constraintKindName(dcSpec.kind) })],
            };
          }
          const val = dcSpec.kind === 'diameter' ? arc.radius * 2 : arc.radius;
          return {
            nextState: {
              ...state,
              step: 2,
              mode: 'VALUE',
              entityIds: [hit.id],
              clickPoints: [pt],
              numbers: [val],
              prompt: paramMsg('dcValue', { cmd: state.name, label: constraintKindName(dcSpec.kind), val: val.toFixed(prec) }),
              options: [{ label: paramMsg('lockChip', { val: val.toFixed(prec) }), keyword: exactValueText(val) }],
            },
          };
        }
        // After a rejected 2nd pick, leave PICK_OR_VALUE -> PICK so typing a value next cannot silently apply to only the 1st edge (K1).
        const isLinearDist =
          dcSpec.kind === 'distance' || dcSpec.kind === 'horizontalDist' || dcSpec.kind === 'verticalDist';
        const rejectedState: ActiveCommandState =
          prevIds.length === 1 && state.mode === 'PICK_OR_VALUE'
            ? {
                ...state,
                mode: 'PICK',
                numbers: [],
                options: [],
                prompt: paramMsg('dcSecond', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
              }
            : state;
        if (!hit) {
          const lockedHit = pickBestEntity(doc, pt, pickTol, (e) => isEntityVisible(e, doc) && isEntityLocked(e, doc));
          if (lockedHit) {
            return {
              nextState: rejectedState,
              logs: [paramMsg('dcPickLocked', { cmd: state.name, layer: lockedHit.layer })],
            };
          }
          if (ellipseUnderCursor(doc, pt, pickTol)) {
            return {
              nextState: rejectedState,
              logs: [paramMsg('gcEllipseClicked', { cmd: state.name })],
            };
          }
          if (isLinearDist) {
            const otherHit = pickBestEntity(doc, pt, pickTol, (e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc));
            if (otherHit) {
              return {
                nextState: rejectedState,
                logs: [paramMsg('dcPickUnsupported', { cmd: state.name, label: constraintKindName(dcSpec.kind), type: entityTypeName(otherHit.type) })],
              };
            }
            const insideCircle = doc.entities.some(
              (e) =>
                e.type === 'circle' &&
                isEntityVisible(e, doc) &&
                !isEntityLocked(e, doc) &&
                Math.hypot(pt.x - e.center.x, pt.y - e.center.y) < e.radius,
            );
            if (insideCircle) {
              return {
                nextState: rejectedState,
                logs: [paramMsg('dcPickCircleRim', { cmd: state.name })],
              };
            }
            return {
              nextState: rejectedState,
              logs: [paramMsg(prevIds.length === 1 ? 'dcPickNothingSecond' : 'dcPickNothingFirst', { cmd: state.name })],
            };
          }
          return {
            nextState: rejectedState,
            logs: [
              dcSpec.allowTwo
                ? paramMsg('dcCompatible', { cmd: state.name, label: constraintKindName(dcSpec.kind) })
                : paramMsg('dcCircle', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
            ],
          };
        }
        if (prevIds.length === 0) {
          const clicks1 = [pt];
          const ptIdx1 = deriveDimPointIndices(dcSpec.kind, [hit], clicks1);
          const measured1 = measureDimensionInputValue(dcSpec.kind, [hit], ptIdx1);
          if (!dcSpec.allowTwo) {
            const val = measured1 ?? 10;
            return {
              nextState: {
                ...state,
                step: 2,
                mode: 'VALUE',
                entityIds: [hit.id],
                clickPoints: clicks1,
                numbers: [val],
                prompt: paramMsg('dcValue', { cmd: state.name, label: constraintKindName(dcSpec.kind), val: val.toFixed(prec) }),
                options: [{ label: paramMsg('lockChip', { val: val.toFixed(prec) }), keyword: exactValueText(val) }],
              },
            };
          }
          if (measuresZeroAcross(dcSpec.kind, measured1, hit)) {
            // An edge across the direction measures 0 on its own: never offer 0.00, measure to a second object.
            return {
              nextState: {
                ...state,
                step: 1,
                mode: 'PICK',
                entityIds: [hit.id],
                clickPoints: clicks1,
                numbers: [],
                options: [],
                prompt: paramMsg('dcZeroEdge', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
              },
            };
          }
          if (measured1 !== null && Number.isFinite(measured1)) {
            return {
              nextState: {
                ...state,
                step: 1,
                mode: 'PICK_OR_VALUE',
                entityIds: [hit.id],
                clickPoints: clicks1,
                numbers: [measured1],
                prompt: paramMsg('dcValueOrSecond', { cmd: state.name, label: dimensionTargetLabel(dcSpec.kind, [hit]), val: measured1.toFixed(prec) }),
                options: [{ label: paramMsg('lockChip', { val: measured1.toFixed(prec) }), keyword: exactValueText(measured1) }],
              },
            };
          }
          return {
            nextState: {
              ...state,
              step: 1,
              mode: 'PICK',
              entityIds: [hit.id],
              clickPoints: clicks1,
              prompt: paramMsg('dcSecond', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
            },
          };
        }
        if (prevIds.length === 1 && dcSpec.allowTwo) {
          // An angle between two edges of one polyline: the second click picks another segment of the same object.
          const firstClick = state.clickPoints?.[0];
          const otherEdge = dcSpec.kind === 'angle' && hit.type === 'polyline' && firstClick &&
            closestPolylineEdgeIndices(hit, firstClick)?.[0] !== closestPolylineEdgeIndices(hit, pt)?.[0];
          if (prevIds[0] === hit.id && !otherEdge) {
            return { nextState: rejectedState, logs: [paramMsg('dcOtherSecond', { cmd: state.name })] };
          }
          const e1 = doc.entities.find((e) => e.id === prevIds[0]);
          if (!e1) return { nextState: null };
          const clicks2 = [...(state.clickPoints ?? []), pt];
          const ptIdx2 = deriveDimPointIndices(dcSpec.kind, [e1, hit], clicks2);
          const measured2 = measureDimensionInputValue(dcSpec.kind, [e1, hit], ptIdx2) ?? 10;
          return {
            nextState: {
              ...state,
              step: 2,
              mode: 'VALUE',
              entityIds: [e1.id, hit.id],
              clickPoints: clicks2,
              numbers: [measured2],
              prompt: paramMsg('dcValue', { cmd: state.name, label: dimensionTargetLabel(dcSpec.kind, [e1, hit]), val: measured2.toFixed(prec) }),
              options: [{ label: paramMsg('lockChip', { val: measured2.toFixed(prec) }), keyword: exactValueText(measured2) }],
            },
          };
        }
        return { nextState: state };
      }

      return null;
    }
  }
}

export function tryHandleV3CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const kw = rawInput.trim().toUpperCase();
  switch (state.name) {
    case 'DIMBREAK': {
      if (kw === 'CANCEL' || kw === 'ANNULLER') return { nextState: null };
      if (kw !== 'AUTO' && kw !== 'AUTOMATIC' && kw !== 'AUTOMATISK' && kw !== 'A') {
        // Coordinates and transparent M2P/FROM modifiers belong to the shared point parser.
        return kw ? null : { nextState: state, logs: ['DIMBREAK: Choose Automatic, or click the dimension line for a manual gap.'] };
      }
      const onlyIds = state.entityIds?.length ? new Set(state.entityIds) : undefined;
      const result = breakDimensionsAtCrossings(doc, onlyIds);
      if (!result.addedCount) return {
        nextState: null,
        logs: ['DIMBREAK: No new crossings on the visible, unlocked dimensions. Existing gaps were preserved.'],
      };
      return {
        nextState: null,
        docPatch: (d) => breakDimensionsAtCrossings(d, onlyIds).doc,
        pushUndo: true,
        selection: new Set(result.dimensionIds),
        logs: [historyLine('DIMBREAK: Added {gaps} on {dimensions}.', {
          gaps: historyCount(result.addedCount, '1 automatic gap', '{count} automatic gaps'),
          dimensions: historyCount(result.dimensionIds.length, '1 dimension', '{count} dimensions'),
        })],
      };
    }
    case 'DELCONSTRAINT': {
      const total = doc.constraints?.length ?? 0;
      const da = paramLang() === 'da';
      if (state.step === 2) {
        const ids = state.entityIds ?? [];
        if (kw === 'YES' || kw === 'JA' || kw === 'Y' || kw === 'J') {
          const removed = deleteConstraintsForEntities(doc, ids);
          const n = total - (removed.constraints?.length ?? 0);
          return {
            nextState: null,
            docPatch: (d) => deleteConstraintsForEntities(d, ids),
            preSolved: true, // removing rules never moves anything
            pushUndo: true,
            logs: [paramMsg('delSome', { n, m: ids.length })],
          };
        }
        if (kw === 'PICK' || kw === 'P' || kw === 'VÆLG') {
          return { nextState: delConstraintPickState(total), selection: new Set<string>() };
        }
        return { nextState: null, logs: [paramMsg('delCancelled')] };
      }
      if (state.step === 1) {
        if (kw === 'YES' || kw === 'JA' || kw === 'Y' || kw === 'J') {
          return {
            nextState: null,
            docPatch: (d) => deleteConstraintsForEntities(d),
            preSolved: true, // removing rules never moves anything
            pushUndo: true,
            logs: [paramMsg('delAllDone', { n: total })],
          };
        }
        return { nextState: null, logs: [paramMsg('delCancelled')] };
      }
      if (kw === 'ALL' || kw === 'ALLE' || kw === 'A') {
        return {
          nextState: {
            ...state,
            step: 1,
            mode: 'CONFIRM',
            prompt: paramMsg('delAllConfirmPrompt', { n: total }),
            options: [
              { label: da ? `Ja, slet alle ${total}` : `Yes, delete all ${total}`, keyword: 'YES' },
              { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
            ],
          },
        };
      }
      const picked = state.entityIds ?? [];
      if ((kw === '' || kw === 'DONE') && picked.length > 0) {
        const removed = deleteConstraintsForEntities(doc, picked);
        const n = total - (removed.constraints?.length ?? 0);
        if (n === 0) return { nextState: null, logs: [paramMsg('delNone')] };
        return {
          nextState: null,
          docPatch: (d) => deleteConstraintsForEntities(d, picked),
          preSolved: true, // removing rules never moves anything
          pushUndo: true,
          selection: new Set<string>(),
          logs: [paramMsg('delSome', { n, m: picked.length })],
        };
      }
      return { nextState: null, logs: [paramMsg('delCancelled')] };
    }
    case 'CONSTRAINT_RESOLVE': {
      let pending: ConflictPending | null = null;
      try {
        pending = state.pendingText ? (JSON.parse(state.pendingText) as ConflictPending) : null;
      } catch {
        pending = null;
      }
      if (pending?.back && (kw === 'VALUE' || kw === 'RET' || kw === 'V')) {
        return { nextState: pending.back };
      }
      const isRemove = kw === 'REMOVE' || kw === 'FJERN' || kw === 'Y' || kw === 'YES' || kw === 'JA';
      const isCancel = kw === '' || kw === 'CANCEL' || kw === 'FORTRYD' || kw === 'N' || kw === 'NO' || kw === 'NEJ';
      // Typing a new value on a dimension conflict retries the value step directly.
      if (pending?.back && !isRemove && !isCancel) {
        return tryHandleV3CommandInput(pending.back, rawInput, doc);
      }
      if (!pending || !isRemove) {
        return { nextState: pending?.next ?? null, logs: ['Cancelled — drawing unchanged.'] };
      }
      const { cmd, removeId } = pending;
      if (pending.stamp !== undefined && pending.stamp !== constraintsStamp(doc)) {
        return {
          nextState: pending.next ?? null,
          logs: [historyLine('{cmd}: The constraints changed since — nothing removed.', { cmd })],
        };
      }
      const doneLog = historyLine('{cmd}: Removed the blocking constraint and applied the new one.', { cmd });
      if (pending.spec && pending.entityIds) {
        const outcome = tryApplyConstraintSafely(doc, {
          ...pending.spec,
          entityIds: pending.entityIds,
          removeConstraintIds: [removeId],
        });
        if (!outcome.ok) return { nextState: pending.next ?? null, logs: [`${cmd}: ${outcome.warning ?? ''}`] };
        const solvedDoc = outcome.doc;
        return { nextState: pending.next ?? null, docPatch: () => solvedDoc, preSolved: true, pushUndo: true, logs: [doneLog] };
      }
      if (pending.update) {
        const { id, patch } = pending.update;
        const target = (doc.constraints ?? []).find((c) => c.id === id);
        if (!target) return { nextState: pending.next ?? null };
        // `null` in the stored patch means "clear this key" (JSON drops undefined), e.g. an old variable label.
        const patched: ParametricConstraint = { ...target };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === undefined) delete (patched as unknown as Record<string, unknown>)[k];
          else (patched as unknown as Record<string, unknown>)[k] = v;
        }
        const trial: CadDocument = {
          ...doc,
          constraints: (doc.constraints ?? []).filter((c) => c.id !== removeId).map((c) => (c.id === id ? patched : c)),
        };
        if (patched.category === 'dimensional') {
          // A new value on a dimensional rule keeps corners together, as when it was placed.
          const kept = updateRuleKeepingCorners(trial, id, {});
          if (!kept.ok) return { nextState: pending.next ?? null, logs: [`${cmd}: ${kept.message}`] };
          const keptDoc = kept.doc;
          return { nextState: pending.next ?? null, docPatch: () => keptDoc, preSolved: true, pushUndo: true, logs: [doneLog, ...(kept.note ? [kept.note] : [])] };
        }
        // Only the edited rule's sketch is re-solved: an independent sketch elsewhere never moves or blocks the fix.
        const solved = solveConstraintsSafe(trial, {
          scopeEntityIds: new Set(patched.entityIds),
          minimalChange: anchorsForConstraints([patched], trial.entities),
        });
        if (solved.rolledBack || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
          return { nextState: pending.next ?? null, logs: [`${cmd}: ${solved.warning ?? paramMsg('unstable')}`] };
        }
        const solvedDoc = solved.doc;
        return { nextState: pending.next ?? null, docPatch: () => solvedDoc, preSolved: true, pushUndo: true, logs: [doneLog] };
      }
      const constraints = pending.constraints ?? [];
      const withoutBlocking = (d: CadDocument): CadDocument => ({
        ...d,
        constraints: (d.constraints ?? []).filter((c) => c.id !== removeId),
      });
      if (constraints.length === 1 && constraints[0].category === 'dimensional') {
        const kept = applyDimensionalKeepingCorners(withoutBlocking(doc), constraints[0]);
        if (!kept.ok) return { nextState: pending.next ?? null, logs: [`${cmd}: ${kept.message}`] };
        const keptDoc = kept.doc;
        return { nextState: pending.next ?? null, docPatch: () => keptDoc, preSolved: true, pushUndo: true, logs: [doneLog, ...(kept.note ? [kept.note] : [])] };
      }
      const res = applyDirectConstraintPatch(withoutBlocking(doc), constraints);
      if (res.rolledBack) {
        return { nextState: pending.next ?? null, logs: [`${cmd}: ${res.warning ?? ''}`] };
      }
      const solvedDirect = res.doc;
      return { nextState: pending.next ?? null, docPatch: () => solvedDirect, preSolved: true, pushUndo: true, logs: [doneLog] };
    }
    case 'GRADIENT':
      if (kw === 'LINEAR' || kw === 'RADIAL' || kw === 'CYLINDRICAL') {
        const style = kw.toLowerCase();
        return {
          nextState: gradientState(doc, style),
          docPatch: (d) => ({ ...d, settings: { ...d.settings, gradientStyle: style as GradientEntity['gradientStyle'] } }),
          logs: [historyLine('GRADIENT: Style set to {style}.', { style: historyPart(styleLabel(style)) })],
        };
      }
      if (kw === 'S' || kw === 'SETTINGS' || kw === 'COLORS' || kw === 'COLOURS') {
        return { nextState: state, openDialog: 'hatch', dialogTab: 'gradient' };
      }
      if (kw === '' || kw === 'DONE') return { nextState: null };
      return null;

    case 'SPIRAL': {
      if (state.mode === 'TURNS') {
        const raw = rawInput.trim();
        const val = raw === '' ? spiralPrefs.turns : (parseCommandNumber(raw) ?? NaN);
        if (!Number.isFinite(val) || val < 0.25 || val > 500) {
          return { nextState: state, logs: ['SPIRAL: Enter a number of turns between 0.25 and 500 (e.g. 2.5).'] };
        }
        spiralPrefs.turns = Math.round(val * 100) / 100;
        const back = { ...state, mode: undefined };
        return { nextState: { ...back, prompt: spiralStepPrompt(back), options: spiralOptions() } };
      }
      if (kw === 'T' || kw === 'TURNS') {
        return {
          nextState: { ...state, mode: 'TURNS', prompt: `SPIRAL: Number of turns <${spiralPrefs.turns}>:`, options: [] },
          expectText: true,
        };
      }
      if (kw === 'D' || kw === 'DIRECTION' || kw === 'CW' || kw === 'CCW') {
        spiralPrefs.ccw = kw === 'CW' ? false : kw === 'CCW' ? true : !spiralPrefs.ccw;
        return { nextState: { ...state, prompt: spiralStepPrompt(state), options: spiralOptions() } };
      }
      const spiralParsed = parseCadInput(rawInput.trim());
      if (spiralParsed.kind === 'number' && Number.isFinite(spiralParsed.value) && spiralParsed.value > 0) {
        const val = spiralParsed.value;
        if (state.step === 1 && state.points.length >= 1) {
          const next = { ...state, step: 2, numbers: [val] };
          return { nextState: { ...next, prompt: spiralStepPrompt(next) } };
        }
        if (state.step === 2 && state.points.length >= 1) {
          return makeSpiral(doc, state.points[0], state.numbers?.[0] ?? 10, val);
        }
      }
      return null;
    }

    case 'BLEND': {
      if (kw !== 'JOIN') return null;
      const join = state.mode !== 'JOIN';
      return { nextState: { ...state, mode: join ? 'JOIN' : undefined, options: blendOptions(join), prompt: blendPrompt(state.step, join) } };
    }

    case 'CETRANSPARENCY': {
      const raw = rawInput.trim();
      if (raw === '') {
        const currentPct = Math.round((doc.settings.defaultTransparency ?? 0) * 100);
        return {
          nextState: null,
          logs: [historyLine('CETRANSPARENCY: Kept default object transparency at {percent}%.', { percent: currentPct })],
        };
      }
      const val = parseCommandNumber(raw) ?? NaN;
      if (!Number.isFinite(val) || val < 0 || val > 90) {
        return { nextState: state, logs: ['Enter a number between 0 and 90.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, defaultTransparency: val / 100 } }),
        logs: [historyLine('CETRANSPARENCY: Default object transparency set to {percent}%.', { percent: val })],
      };
    }

    case 'SPLINEDIT': {
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      if (kw === 'CV' || kw === 'FIT') {
        const mode = kw === 'CV' ? 'cv' : 'fit';
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => (e.id === id && e.type === 'spline' ? { ...e, mode } : e)),
          }),
          pushUndo: true,
          logs: [historyLine('SPLINEDIT: Switched spline to {mode} mode.', { mode: kw })],
        };
      }
      if (kw === 'CLOSE' || kw === 'C' || kw === 'OPEN') {
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) =>
              e.id === id && e.type === 'spline'
                ? { ...e, closed: !e.closed, knots: undefined }
                : e,
            ),
          }),
          pushUndo: true,
          logs: ['SPLINEDIT: Toggled spline Close/Open.'],
        };
      }
      if (kw === 'REVERSE' || kw === 'R') {
        const isFixed = (doc.constraints ?? []).some((c) => c.kind === 'fix' && c.entityIds.includes(id));
        if (isFixed) {
          return {
            nextState: null,
            logs: ['SPLINEDIT: Parametric FIX constraint prevents reversing anchored spline.'],
          };
        }
        return {
          nextState: null,
          docPatch: (d) => {
            const target = d.entities.find((e) => e.id === id && e.type === 'spline');
            if (!target || target.type !== 'spline') return d;
            const reversedDoc: CadDocument = {
              ...d,
              entities: d.entities.map((e) => (e.id === id && e.type === 'spline' ? reverseSpline(e) : e)),
            };
            return remapConstraintsAfterReverse(reversedDoc, [target]);
          },
          pushUndo: true,
          logs: ['SPLINEDIT: Reversed spline control points.'],
        };
      }
      return { nextState: null };
    }

    case 'TCASE': {
      const modeMap: Record<string, 'upper' | 'lower' | 'title' | 'sentence' | 'toggle'> = {
        UPPER: 'upper',
        U: 'upper',
        LOWER: 'lower',
        L: 'lower',
        TITLE: 'title',
        T: 'title',
        SENTENCE: 'sentence',
        S: 'sentence',
        TOGGLE: 'toggle',
      };
      const mode = modeMap[kw];
      if (!mode) return { nextState: state, logs: ['Choose UPPER, LOWER, TITLE, SENTENCE, or TOGGLE.'] };
      const idSet = new Set(state.entityIds ?? []);
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (idSet.has(e.id) ? changeTextCase([e], mode)[0] : e)),
        }),
        pushUndo: true,
        logs: [historyLine('TCASE: Converted text case to {mode}.', { mode: mode.toUpperCase() })],
      };
    }

    case 'ARCTEXT': {
      const text = rawInput.trim();
      const arc = doc.entities.find((e) => e.id === state.entityIds?.[0] && e.type === 'arc');
      if (!text || !arc || arc.type !== 'arc') return { nextState: null };
      const ent: ArcTextEntity = createArcTextEntity({
        ...makeBaseProps(doc),
        layer: doc.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : doc.currentLayer,
        center: { ...arc.center },
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        text,
        height: doc.settings.textHeight || defaultTextHeightForUnits(doc.settings.units),
        standardHeight: doc.settings.textHeight,
        side: 'convex',
        offsetFromArc: 4,
      });
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        selection: new Set([ent.id]),
        logs: [historyLine('ARCTEXT: Placed "{text}" along arc.', { text })],
      };
    }

    case 'DIMLUNIT': {
      const raw = rawInput.trim();
      if (!raw) return { nextState: null };
      const index = linearFormats.findIndex((name, i) => raw === String(i + 2) || raw.toLowerCase() === name.toLowerCase());
      if (index < 0) return { nextState: state, logs: ['DIMLUNIT: 2 Decimal / 3 Engineering / 4 Architectural / 5 Fractional'] };
      const format = index + 2;
      return {
        nextState: null, pushUndo: true,
        docPatch: d => upsertDimStyle(d, { ...d.dimStyle, ...chooseLinearFormat(d.dimStyle, d.settings.units, format) }, true),
        logs: [historyLine('DIMLUNIT = {format} ({name})', { format, name: historyPart(linearFormats[index]) })],
      };
    }
    case 'DIMSCALE': {
      const cur = doc.dimStyle?.scale > 0 && Number.isFinite(doc.dimStyle.scale) ? doc.dimStyle.scale : 1;
      const raw = rawInput.trim();
      if (!raw) return { nextState: null, logs: [historyLine('DIMSCALE: Kept {scale}.', { scale: cur })] };
      const m = /^(?:1\s*:\s*)?(\d+(?:[.,]\d+)?)$/.exec(raw);
      const n = m ? (m[1].includes(',') ? (parseCommandNumber(m[1]) ?? NaN) : Number(m[1])) : NaN;
      if (!(n > 0) || !Number.isFinite(n)) {
        return { nextState: state, logs: ['DIMSCALE: Type a positive scale factor such as 1, 0.5 or 50, or pick one of the options.'] };
      }
      if (n > 1e6) return { nextState: state, logs: ['DIMSCALE: The largest scale is 1000000 — type a smaller one.'] };
      if (Math.abs(n - cur) < 1e-9) {
        return { nextState: null, logs: [historyLine('DIMSCALE: Kept {scale}.', { scale: cur })] };
      }
      return {
        nextState: null,
        docPatch: (d) => upsertDimStyle(d, { ...d.dimStyle, scale: n }, true),
        pushUndo: true,
        logs: [historyLine('DIMSCALE: Dimension scale set to {scale}.', { scale: n })],
      };
    }

    case 'CANNOSCALE': {
      const raw = rawInput.trim().toUpperCase();
      if (!raw) return { nextState: null, logs: [historyLine('CANNOSCALE: Kept {scale}.', { scale: formatDrawingScale(getActiveAnnotationScale(doc)) })] };
      if (raw === 'PAPERHEIGHT') {
        const selected = new Set(state.entityIds);
        const notes = doc.entities.filter(e => acceptsPaperHeight(e) && !isEntityLocked(e, doc));
        const picked = notes.filter(e => selected.has(e.id));
        return { nextState: null, togglePanel: 'properties', selection: new Set((picked.length ? picked : notes).map(e => e.id)) };
      }
      if (raw === 'MAKEANNO') return makeSelectedTextAnnotative(state, doc);
      const n = parseDrawingScale(raw, { readComma: parseCommandNumber }) ?? NaN;
      if (!(n > 0)) return { nextState: state, logs: ['CANNOSCALE: Type a scale such as 1:50 or 5:1, or pick one of the options.'] };
      // Same limit as the project file loader, so a saved drawing always opens again.
      if (n > 1e6) return { nextState: state, logs: ['CANNOSCALE: The largest scale is 1:1000000 — type a smaller one.'] };
      return {
        nextState: null,
        docPatch: (d) => applyAnnotationScale(d, n),
        pushUndo: true,
        logs: [historyLine('CANNOSCALE: Annotative scale set to {scale}.', { scale: formatDrawingScale(n) })],
      };
    }

    case 'GOTOURL': {
      const url = rawInput.trim();
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (e.id === id ? { ...e, url: url || undefined } : e)),
        }),
        pushUndo: true,
        logs: [url ? historyLine('GOTOURL: Attached hyperlink "{url}".', { url }) : 'GOTOURL: Removed hyperlink.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP': {
      const targetId = state.entityIds?.[0];
      const target = doc.entities.find((e) => e.id === targetId);
      if (state.mode === 'POLY') {
        if (kw === 'U' || kw === 'UNDO') return { nextState: clipPolygonState(state, state.points.slice(0, -1), target) };
        if (kw === '' || kw === 'C' || kw === 'CLOSE') {
          if (state.points.length < 3) {
            return { nextState: state, logs: [historyLine('{cmd}: A clip polygon needs at least 3 corners — click more corners, or press Esc.', { cmd: state.name })] };
          }
          return applyClipBoundary(state, state.points, historyLine('{cmd}: Applied clip polygon with {count} corners.', { cmd: state.name, count: state.points.length }));
        }
        return null;
      }
      if (state.step !== 0) return null;
      if (state.mode === 'EXISTING' && (kw === 'N' || kw === 'NEW' || kw === 'R' || kw === 'RECT' || kw === 'RECTANGULAR')) {
        return {
          nextState: createClipState(state.name as 'XCLIP' | 'IMAGECLIP', targetId ?? '', target, { replace: true }),
        };
      }
      if (kw === 'P' || kw === 'POLYGONAL') return { nextState: clipPolygonState({ ...state, mode: 'POLY' }, [], target) };
      if (kw === 'F' || kw === 'FRAME') {
        const show = !doc.settings.clipFrame;
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, settings: { ...d.settings, clipFrame: show } }),
          pushUndo: true,
          logs: [show
            ? historyLine('{cmd}: Clip frames are shown on screen (not printed).', { cmd: state.name })
            : historyLine('{cmd}: Clip frames are hidden.', { cmd: state.name })],
        };
      }
      if (kw === 'D' || kw === 'DELETE') {
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => {
              if (e.id !== targetId) return e;
              if (e.type === 'insert') return withInsertClip(e, undefined);
              if (e.type === 'xref') return clipXrefEntity(e, undefined);
              if (e.type === 'image') return clipImageEntity(e, undefined);
              return e;
            }),
          }),
          pushUndo: true,
          logs: [historyLine('{cmd}: Removed clip boundary.', { cmd: state.name })],
        };
      }
      if (kw === 'OFF' || kw === 'ON') {
        const off = kw === 'OFF';
        const toggled =
          target?.type === 'insert'
            ? withInsertClipOff(target, off, doc)
            : target?.type === 'xref'
              ? setXrefClipOff(target, off)
              : target?.type === 'image'
                ? setImageClipOff(target, off)
                : null;
        if (!toggled) {
          return {
            nextState: state,
            logs: [off
              ? (target?.type === 'insert'
                ? historyLine('{cmd}: This block has no clip that is on.', { cmd: state.name })
                : historyLine('{cmd}: This object has no clip that is on.', { cmd: state.name }))
              : (target?.type === 'insert'
                ? historyLine('{cmd}: This block has no clip that is off.', { cmd: state.name })
                : historyLine('{cmd}: This object has no clip that is off.', { cmd: state.name }))],
          };
        }
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => {
              if (e.id !== targetId) return e;
              if (e.type === 'insert') return withInsertClipOff(e, off, d) ?? e;
              if (e.type === 'xref') return setXrefClipOff(e, off) ?? e;
              if (e.type === 'image') return setImageClipOff(e, off) ?? e;
              return e;
            }),
          }),
          pushUndo: true,
          logs: [off
            ? historyLine('{cmd}: Clip turned off — the whole object shows and the boundary is kept (On turns it on again).', { cmd: state.name })
            : historyLine('{cmd}: Clip turned on again.', { cmd: state.name })],
        };
      }
      if (state.mode === 'EXISTING') {
        // Scripts, macros and MCP that pass explicit coordinates directly on an already-clipped object continue to work.
        const trimmed = rawInput.trim();
        if (trimmed) {
          const parsed = parseCadInput(trimmed, null, null, doc.ucs);
          if (parsed.kind === 'point') {
            return { nextState: clipOppositeCornerState(state, parsed.point, target) };
          }
        }
        return {
          nextState: state,
          logs: [historyLine('{cmd}: {target} already has a clip — choose New boundary, Off/On, Delete, or press Esc.', {
            cmd: state.name,
            target: target ? clipTargetLabel(target) : historyPart('this object'),
          })],
        };
      }
      return null;
    }

    case 'SKETCH':
      if (state.mode === 'TOL') {
        const raw = rawInput.trim();
        const val = raw === '' ? sketchPrefs.smooth : (parseCommandNumber(raw) ?? NaN);
        if (!Number.isFinite(val) || val < 0 || val > 50) {
          return { nextState: state, logs: ['SKETCH: Enter a smoothing between 0 (keep every sample) and 50 screen pixels.'] };
        }
        sketchPrefs.smooth = val;
        return { nextState: sketchState(doc, state.points, state.step ?? 0) };
      }
      if (kw === 'TOL' || kw === 'SMOOTH') {
        return {
          nextState: {
            ...state,
            mode: 'TOL',
            prompt: `SKETCH: Smoothing in screen pixels — larger gives fewer points <${sketchPrefs.smooth}>:`,
            options: [],
          },
          expectText: true,
        };
      }
      if (kw === 'TYPE') {
        sketchPrefs.type = sketchPrefs.type === 'polyline' ? 'spline' : 'polyline';
        return { nextState: sketchState(doc, state.points, state.step ?? 0) };
      }
      if (kw === 'U' && state.points.length > 0) {
        return { nextState: sketchState(doc, state.points.slice(0, -1), state.step ?? 0) };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null, logs: kw === '' && (state.step ?? 0) === 0 ? ['SKETCH: Nothing drawn.'] : [] };
        const base = { ...makeBaseProps(doc), layer: curveLayer(doc) };
        const ent: CadEntity =
          sketchPrefs.type === 'spline' && state.points.length >= 3
            ? { ...base, type: 'spline', points: state.points.map((p) => ({ x: p.x, y: p.y })), closed: false }
            : { ...base, type: 'polyline', vertices: state.points.map((p) => ({ x: p.x, y: p.y })), closed: false };
        return {
          nextState: sketchState(doc, [], (state.step ?? 0) + 1),
          docPatch: (d) => appendCurve(d, ent),
          pushUndo: true,
          logs: [historyLine('SKETCH: Created a {type} from {count} clicked points. Keep drawing, or Esc/Enter when done.', { type: ent.type, count: state.points.length })],
        };
      }
      return null;

    case 'SPLINECV':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE' || kw === 'C') {
        if (state.points.length < 2) return { nextState: null };
        const ent: CadEntity = {
          ...makeBaseProps(doc),
          layer: curveLayer(doc),
          type: 'spline',
          points: state.points,
          closed: kw === 'C',
          mode: 'cv',
          degree: 3,
        };
        return {
          nextState: null,
          docPatch: (d) => appendCurve(d, ent),
          pushUndo: true,
          logs: [historyLine('SPLINECV: Created NURBS CV spline ({count} control vertices).', { count: state.points.length })],
        };
      }
      return null;

    case 'SUPERHATCH': {
      if (state.mode === 'FILL') {
        if (kw === 'S' || kw === 'SETTINGS') return { nextState: null, openDialog: 'superhatch', dialogTab: 'resume' };
        if (kw === '' || kw === 'DONE') return { nextState: null };
        return null;
      }
      if (state.mode === 'SELECT' && state.pendingText === 'ITEM' && (kw === '' || kw === 'DONE' || kw === 'D')) {
        const made = makeSuperHatchItemBlock(doc, state.entityIds ?? []);
        if (!made) return { nextState: null, openDialog: 'superhatch', logs: ['SUPERHATCH: No objects picked for the item.'] };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, blocks: { ...d.blocks, [made.name]: made.def } }),
          pushUndo: true,
          selection: new Set(),
          openDialog: 'superhatch',
          dialogTab: `item:${made.name}`,
          logs: [
            historyLineCount(made.count,
              'SUPERHATCH: Made item "{name}" ({width} × {height} {units}) from 1 object; the original stays in place.',
              'SUPERHATCH: Made item "{name}" ({width} × {height} {units}) from {count} objects; the originals stay in place.', {
                name: made.name, width: made.width.toFixed(2), height: made.height.toFixed(2), units: doc.settings.units,
              }),
          ],
        };
      }
      return null;
    }

    case 'REGION':
    case 'UNION':
    case 'SUBTRACT':
    case 'INTERSECT': {
      if (state.mode !== 'SELECT' && state.mode !== 'PICK_BASE') return null;
      if (kw === 'KEEP' || kw === 'K') {
        const keep = !state.keepBooleanSources;
        return {
          nextState: {
            ...state,
            prompt: booleanSelectPrompt(state.name, state.entityIds?.length ?? 0, state.mode, keep),
            options: booleanOptions(keep),
            keepBooleanSources: keep,
          },
          logs: [keep
            ? historyLine('{cmd}: For this run, the picked shapes stay and the result is added.', { cmd: state.name })
            : historyLine('{cmd}: For this run, the picked shapes are replaced by the result.', { cmd: state.name })],
        };
      }
      if (kw === '' || kw === 'DONE' || kw === 'D') {
        const ids = state.entityIds ?? [];
        if (ids.length === 0) return { nextState: null, logs: [historyLine('{cmd}: Cancelled — nothing picked.', { cmd: state.name })] };
        const keep = Boolean(state.keepBooleanSources);
        if (state.name === 'REGION') return runRegion(doc, ids, keep);
        return runBoolean(state.name as 'UNION' | 'SUBTRACT' | 'INTERSECT', doc, ids, keep);
      }
      return null;
    }

    case 'LASSO':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === 'WINDOW' || kw === 'W') {
        return {
          nextState: {
            ...state,
            mode: 'window',
            prompt: `LASSO (Window · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === 'CROSSING' || kw === 'C') {
        return {
          nextState: {
            ...state,
            mode: 'crossing',
            prompt: `LASSO (Crossing · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 3) return { nextState: null, logs: ['LASSO: Need at least 3 points.'] };
        const isCrossing = state.mode !== 'window';
        const sel = selectEntitiesByLasso(doc, state.points, isCrossing);
        return { nextState: null, selection: sel, logs: [isCrossing
          ? historyLineCount(sel.size, 'LASSO (Crossing): Selected 1 object.', 'LASSO (Crossing): Selected {count} objects.')
          : historyLineCount(sel.size, 'LASSO (Window): Selected 1 object.', 'LASSO (Window): Selected {count} objects.')] };
      }
      return null;

    case 'FENCE':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null, logs: ['FENCE: Need at least 2 points.'] };
        const sel = selectEntitiesByFence(doc, state.points);
        return { nextState: null, selection: sel, logs: [historyLineCount(sel.size, 'FENCE: Selected 1 object crossed by fence.', 'FENCE: Selected {count} objects crossed by fence.')] };
      }
      return null;

    default: {
      const gcSpec = DIRECT_GEOM_CONSTRAINTS[state.name];
      if (gcSpec) {
        if (gcSpec.arity === 3 && (state.entityIds?.length ?? 0) === 2 && (kw === '' || kw === 'MID')) {
          const e1 = doc.entities.find((e) => e.id === state.entityIds![0]);
          const e2 = doc.entities.find((e) => e.id === state.entityIds![1]);
          if (!e1 || !e2) return { nextState: null };
          const c = buildGeomConstraintForPair('symmetric', e1, e2);
          const res = applyDirectConstraintPatch(doc, [c]);
          if (res.rolledBack) {
            const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds);
            return { nextState: resolve, logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
          }
          return {
            nextState: null,
            docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
            pushUndo: true,
            logs: [paramMsg('gcSymMid', { cmd: state.name })],
          };
        }
        if (kw === '') {
          return { nextState: null, logs: [paramMsg('cmdFinished', { cmd: state.name })] };
        }
        return null;
      }

      const dcSpec = DIRECT_DIM_CONSTRAINTS[state.name];
      if (dcSpec) {
        const ids = state.entityIds ?? [];
        if (ids.length === 0) {
          return kw === '' ? { nextState: null, logs: [paramMsg('cmdCancelled', { cmd: state.name })] } : null;
        }
        // While still waiting for a second object pick (e.g. DCANGLE or circle/point DCDISTANCE), do not accept a value yet
        if (state.mode === 'PICK') {
          if (kw === '') return { nextState: null, logs: [paramMsg('cmdCancelled', { cmd: state.name })] };
          return { nextState: state, logs: [paramMsg('dcSecondFirst', { cmd: state.name })] };
        }
        const defaultVal = state.numbers?.[0];
        const raw = rawInput.trim();
        let normalizedRaw = raw;
        if (isTypedCommaModeActive() && raw.includes(',') && /^[@#]?[-+\d.,\s]+$/.test(raw)) {
          const parsedVal = parseCommandNumber(raw, dcSpec.kind === 'angle');
          if (parsedVal === null) {
            return { nextState: state, logs: [`${state.name}: ${paramMsg('badFormula', { expr: raw, known: '' })}`] };
          }
          normalizedRaw = String(parsedVal);
        }
        const expr = normalizedRaw === '' ? (defaultVal !== undefined ? exactValueText(defaultVal) : '') : normalizedRaw;
        if (!expr) return { nextState: null };
        const num = Number(expr);
        const isPlainNum = Number.isFinite(num);
        // Check the value before solving: an unknown variable / broken formula or a size <= 0 gets a precise message
        // (and the prompt stays open for a new value) instead of a generic solver failure.
        const paramValues = resolveParameters(doc.parameters ?? []).values;
        const evaluated = isPlainNum ? num : evalParamExpr(expr, paramValues);
        if (evaluated === null || !Number.isFinite(evaluated)) {
          const names = Object.keys(paramValues);
          const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }) : '';
          return { nextState: state, logs: [`${state.name}: ${paramMsg('badFormula', { expr, known })}`] };
        }
        if (dimensionValueMustBePositive(dcSpec.kind) && evaluated <= 0) {
          return { nextState: state, logs: [paramMsg('dcPositive', { cmd: state.name })] };
        }
        const pickedEnts = ids
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const figurePart = state.dimFigurePart;
        const pointIndices = figurePart?.pointIndices ?? deriveDimPointIndices(dcSpec.kind, pickedEnts, state.clickPoints);
        const angleReference = joinedAngleReference(dcSpec.kind, pickedEnts, evaluated, pointIndices);
        const c: ParametricConstraint = {
          id: createId('con'),
          category: 'dimensional',
          kind: dcSpec.kind,
          entityIds: ids,
          expression: expr,
          ...(isPlainNum ? { targetValue: num } : {}),
          ...(pointIndices ? { pointIndices } : {}),
          ...(angleReference ? { angleReference } : {}),
        };
        // The same corner plan as a sketch dimension (dc-maal-hjoerner-01): ends that meet keep meeting, other edges
        // keep their length and direction where they can, and a value that cannot be met changes nothing.
        const res = applyDimensionalKeepingCorners(doc, c);
        if (!res.ok) {
          if (res.reason === 'redundant') {
            // Say which hole or edge was picked, show it, and show the holes that are still free (greb-paa-bundet-01).
            const fb = redundantRuleFeedback(doc, c);
            return {
              nextState: state,
              logs: [`${state.name}: ${fb.message}`],
              outcome: { cmd: state.name, summary: fb.message, tone: 'warn', zero: true, changedIds: fb.highlightIds },
            };
          }
          const resolve = res.reason === 'failed' ? conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { back: state }) : null;
          return {
            nextState: resolve ?? state,
            logs: [`${state.name}: ${res.message || paramMsg('dcBadOrConflict')}`],
          };
        }
        const solvedDoc = res.doc;
        return {
          nextState: null,
          docPatch: (d) => (d === doc ? solvedDoc : (() => {
            const again = applyDimensionalKeepingCorners(d, c);
            return again.ok ? again.doc : d;
          })()),
          preSolved: true,
          pushUndo: true,
          logs: [
            paramMsg('dcApplied', {
              cmd: state.name,
              label: figurePart ? figurePartLabel(dcSpec.kind, figurePart.part) : constraintKindName(dcSpec.kind),
              v: expr,
            }),
            ...(res.note ? [res.note] : []),
          ],
        };
      }

      return null;
    }
  }
}

export function tryComputeV3Preview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
): CommandPreview | null {
  const zoom = Math.max(doc.camera?.zoom ?? 1, 1e-9);
  const pickTol = 10 / zoom;

  // Shared fill-area hover outline: HATCH (pick step), GRADIENT, SUPERHATCH fill step.
  const isHatchPick = state.name === 'HATCH' && !state.mode && state.step === 0;
  if (isHatchPick || state.name === 'GRADIENT' || (state.name === 'SUPERHATCH' && state.mode === 'FILL')) {
    const loops = hoverFillArea(doc, cursor);
    if (!loops) return { entities: [], rubberBands: [] };
    if (fillOutlineCache.loops !== loops) {
      fillOutlineCache.loops = loops;
      fillOutlineCache.outline = loops.map((l) => ({
        ...makeBaseProps(doc),
        type: 'polyline',
        color: '#f59e0b',
        linetype: 'DASHED',
        vertices: l.map((p) => ({ x: p.x, y: p.y })),
        closed: true,
      }));
    }
    const outline = fillOutlineCache.outline;
    if (state.name === 'GRADIENT') {
      const g = gradientSettings(doc);
      const ghost: GradientEntity = {
        ...makeBaseProps(doc),
        type: 'gradient',
        loops,
        color1: g.color1,
        color2: g.color2,
        // Same style resolution as the click (settings win, so a change in the dialog shows at once).
        gradientStyle: (doc.settings.gradientStyle ?? (state.mode as GradientEntity['gradientStyle'])) || 'linear',
        angle: g.angle,
        opacity: Math.min(0.5, g.opacity),
      };
      return { entities: [ghost, ...outline], rubberBands: [] };
    }
    if (state.name === 'SUPERHATCH') {
      const payload = shPayload(state);
      if (!payload) return { entities: outline, rubberBands: [] };
      // Identity keys only (no string building per mouse move): parsed payload, area, block table.
      if (shPreviewCache.payload !== payload || shPreviewCache.loops !== loops || shPreviewCache.blocks !== doc.blocks) {
        const blocks = { ...payload.pending, ...doc.blocks };
        shPreviewCache.payload = payload;
        shPreviewCache.blocks = doc.blocks;
        shPreviewCache.loops = loops;
        // Work budget: very fine fills show the outline only while hovering (the click still fills).
        if (superHatchWorkEstimate(doc, loops, payload.opts, blocks) > SUPERHATCH_PREVIEW_MAX_CELLS) {
          shPreviewCache.inserts = [];
          shPreviewCache.count = 0;
          return { entities: outline, rubberBands: [] };
        }
        const res = computeSuperHatch(doc, loops, payload.opts, blocks);
        shPreviewCache.count = res.stats.total;
        const usesPending = payload.opts.items.some((n) => !doc.blocks[n]);
        if (!usesPending) {
          // Ghost at most 1500 items; larger fills show the outline only (still fast on big areas).
          shPreviewCache.inserts = res.inserts.length <= 1500 ? res.inserts : [];
        } else if (res.inserts.length <= 600) {
          // Library symbols are not in the drawing until the first fill: draw their resolved geometry.
          const view: CadDocument = { ...doc, blocks };
          shPreviewCache.inserts = res.inserts.flatMap((ins) => {
            const kids = resolveInsertEntities(ins, view);
            return ins.clipPolygon ? clipEntitiesToPolygon(kids, ins.clipPolygon, view) : kids;
          });
        } else {
          shPreviewCache.inserts = [];
        }
      }
      if (!shPreviewCache.combined || shPreviewCache.combinedInserts !== shPreviewCache.inserts || shPreviewCache.combinedOutline !== outline) {
        shPreviewCache.combined = [...shPreviewCache.inserts, ...outline];
        shPreviewCache.combinedInserts = shPreviewCache.inserts;
        shPreviewCache.combinedOutline = outline;
      }
      return { entities: shPreviewCache.combined, rubberBands: [] };
    }
    return { entities: outline, rubberBands: [] };
  }

  if (state.name === 'SKETCH' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: [...state.points, cursor].map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        },
      ],
      rubberBands: [],
    };
  }
  if (state.name === 'ELLIPSEARC' && state.step >= 1 && state.points.length >= 1) {
    const c = state.points[0];
    const bands = [{ p1: c, p2: cursor, dashed: true }];
    if (state.step === 1 && dist(c, cursor) < 1e-9) return { entities: [], rubberBands: bands };
    const ent = buildEllipseArc(doc, state.points, cursor);
    if (!ent) return { entities: [], rubberBands: bands };
    if (state.step >= 3) {
      // Show the full ellipse faintly plus the arc being defined.
      const full = { ...ent, startAngle: undefined, endAngle: undefined, color: '#64748b', linetype: 'DASHED' as const };
      if (state.step === 3) {
        return { entities: [full], rubberBands: bands };
      }
      return { entities: [full, ent], rubberBands: bands };
    }
    return { entities: [ent], rubberBands: bands };
  }
  if (state.name === 'BLEND' && state.step === 1) {
    const first = doc.entities.find((e) => e.id === state.entityIds?.[0]);
    if (!first) return null;
    const hit = nearestOpenCurve(doc, cursor, pickTol * 2);
    const target = hit && getEndpointAndTangent(hit.e, cursor) ? hit.e : null;
    const ghost = blendSpline(doc, first, state.clickPoints?.[0] ?? cursor, target, cursor);
    return { entities: ghost ? [ghost] : [], rubberBands: [] };
  }
  if (state.name === 'SPIRAL' && state.step === 1 && state.points.length >= 1) {
    const r = dist(state.points[0], cursor);
    return {
      entities: r > 1e-9 ? [{ ...makeBaseProps(doc), type: 'circle', center: state.points[0], radius: r, linetype: 'DASHED' } as CadEntity] : [],
      rubberBands: [{ p1: state.points[0], p2: cursor, dashed: true }],
    };
  }
  if (state.name === 'SPLINECV' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'spline',
          points: [...state.points, cursor],
          closed: false,
          mode: 'cv',
          degree: 3,
        },
      ],
      rubberBands: [],
    };
  }
  if (state.name === 'SPIRAL' && state.step === 2 && state.points.length >= 1) {
    const r1 = state.numbers?.[0] ?? 10;
    const r2 = Math.max(1e-6, dist(state.points[0], cursor));
    const pts = generateHelix2D(state.points[0], r1, r2, spiralPrefs.turns, spiralPrefs.ccw, 24);
    return {
      entities: [{ ...makeBaseProps(doc), type: 'polyline', vertices: pts.map((p) => ({ x: p.x, y: p.y })), closed: false }],
      rubberBands: [{ p1: state.points[0], p2: cursor, dashed: true }],
    };
  }
  if ((state.name === 'XCLIP' || state.name === 'IMAGECLIP') && state.mode === 'POLY' && state.points.length >= 1) {
    return {
      entities: [{ ...makeBaseProps(doc), type: 'polyline', vertices: [...state.points, cursor].map((p) => ({ x: p.x, y: p.y })), closed: true }],
      rubberBands: [],
    };
  }
  if ((state.name === 'XCLIP' || state.name === 'IMAGECLIP') && state.step === 1 && state.points.length === 1) {
    const p1 = state.points[0];
    const verts = clipRectPolygon(p1, cursor, doc.ucs);
    if (!verts) {
      return { entities: [], rubberBands: [{ p1, p2: cursor, dashed: true }] };
    }
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: verts,
          closed: true,
        },
      ],
      rubberBands: [],
    };
  }
  if ((state.name === 'LASSO' || state.name === 'FENCE') && state.points.length >= 1) {
    const pts = [...state.points, cursor];
    const bands = [];
    for (let i = 0; i < pts.length - 1; i++) {
      bands.push({ p1: pts[i], p2: pts[i + 1], color: state.name === 'FENCE' ? '#f59e0b' : '#4ade80', dashed: true });
    }
    return { entities: [], rubberBands: bands };
  }
  if (
    (DIRECT_GEOM_CONSTRAINT_NAMES.has(state.name) || DIRECT_DIM_CONSTRAINT_NAMES.has(state.name)) &&
    (state.entityIds?.length ?? 0) >= 1 &&
    state.mode !== 'VALUE'
  ) {
    const picked = (state.entityIds ?? [])
      .map((id) => doc.entities.find((e) => e.id === id))
      .filter((e): e is CadEntity => Boolean(e));
    const lastClick = state.clickPoints?.[state.clickPoints.length - 1];
    return {
      entities: picked,
      rubberBands: lastClick ? [{ p1: lastClick, p2: cursor, color: '#22d3ee', dashed: true }] : [],
    };
  }
  return null;
}
