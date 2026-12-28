import { describe, expect, it } from 'vitest';
import {
  expectWorkGrowth,
  instrumentWorkInput,
  runCountedWork,
  type WorkCounter,
} from '../../test-support/workCount';
import { getLastVertexMatchWorkSteps, resetVertexMatchWorkSteps } from '../core/v4ModifyOps';
import {
  type CadDocument,
  createBlankDocument,
  findUniqueVertexMatchMap,
  joinEntities,
  peditAdvanced,
  pruneStalePolylineTopologyConstraints,
  remapPolylineConstraintsAfterSplitTrim,
  remapPolylineConstraintsByGeometryMatch,
  resolveSnap,
  routeAndProtectActiveTrace,
  runGeometryDoctor,
  type ArcEntity,
  type CadEntity,
  type CircleEntity,
  type LineEntity,
  type ParametricConstraint,
  type PointEntity,
  type PolylineEntity,
  type TextEntity,
} from '../core/index';
import { angleOf, arcEndpoints, DEG2RAD, dist, pt, RAD2DEG, sub } from '../geom/index';
import { deserializeProject, serializeProject } from '../export/index';
import {
  analyzeParametricDof,
  computeApplicableConstraints,
  computeSolveScope,
  createInferredConstraintsForNewEntity,
  extractConstraintComponent,
  getCachedParametricDof,
  hasCollapsedConstrainedEntity,
  hasExceededMaxDisplacement,
  inferLiveDrawingConstraints,
  isComponentCurrentlySatisfied,
  measureConstraintDefaultValue,
  pruneOrphanedConstraints,
  resolveCoincidentPointIndices,
  resolveGeometryEditRollback,
  shouldRejectUnsatisfiedGeometryEdit,
  solveConstraints,
  solveConstraintsSafe,
  solveGripPreviewComponent,
  solveWithPriorityFallback,
} from './index';
import {
  applyDraftingToggle,
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
} from '../../engine/commandRunner';
import { layoutConstraintBadges } from '../renderer/advancedDraw';
import { runAutoLisp } from '../scripting/lisp';
import { runCadScript } from '../scripting/scriptRunner';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
  ...base,
  id,
  type: 'line',
  p1: pt(x1, y1),
  p2: pt(x2, y2),
});
const mkCircle = (id: string, cx: number, cy: number, r: number): CircleEntity => ({
  ...base,
  id,
  type: 'circle',
  center: pt(cx, cy),
  radius: r,
});

// Timing checks on a busy PC (#203, #242). No check in this file holds a wall-clock time against a fixed limit: that
// failed whenever other processes competed for the processor, even with the code unchanged. Each check is a ratio of
// two timings taken in interleaved pairs under the same load (src/test-support/growth.ts), so load cancels out:
//  - growth (`expectGrowthUnder`): the same operation at two sizes 4x apart. Linear code gives about 4 and quadratic
//    about 16; the limit is 8, or 12 where the code already grows faster than linear (both below 16). Two kinds of
//    check differ and say why at the check: AUTOCONSTRAINT is pairwise by design (limit 32, between quadratic and
//    cubic), compacted previews grow less than linearly (limit about 3) and the dual-tree ring search (#85) is
//    measured at sizes 64x apart;
//  - warm against cold (`expectWarmCheaperThanCold`): a call that a cache is meant to make cheap must cost a small
//    fraction of the same call on a fresh copy, so losing the cache fails.
// `prepare` runs untimed before each run. Where a module-level cache could remember the input (inference and
// dofAnalyzer key WeakMaps on entity, vertex-array and constraint-array identity; the anchor graph memoizes probes),
// `prepare` hands each run a fresh copy, so a repeat run never measures a cache hit that a cold call would not get.
type Once<R> = { readonly result: R };
/** Runs the operation once for its result (the functional checks at the test's own size). */
const runOnce = <T, R>(prepare: () => T, measure: (input: T) => R): Once<R> => ({ result: measure(prepare()) });
/** For inputs no cache can remember (pure functions on plain arrays, or deliberately warm measurements). */
const sameInput = (): void => undefined;
/** The same drawing with new entity objects, vertex arrays and constraint array (defeats identity-keyed caches). */
const freshDoc = (doc: CadDocument): CadDocument => ({
  ...doc,
  layers: doc.layers.slice(),
  entities: doc.entities.map((e) => (e.type === 'polyline' ? { ...e, vertices: e.vertices.slice() } : { ...e })),
  constraints: doc.constraints?.slice(),
});
/** Deterministic work-count growth check at sizes [small, big]; returns the result at the big size. */
const expectGrowthUnder = <T, R>(
  label: string,
  sizes: readonly [number, number],
  prepare: (n: number) => T,
  measure: (input: T) => R,
  maxRatio = 8,
): Once<R> => ({
  result: expectWorkGrowth({
    label,
    sizes,
    prepare,
    measure: (input) => {
      resetVertexMatchWorkSteps();
      return measure(input);
    },
    readExtraSteps: getLastVertexMatchWorkSteps,
    maxRatio,
  }).resultBig,
});
/**
 * Deterministic warm-vs-cold work check on the same fresh instrumented drawing:
 * runs `cold.measure(tracked)` once (cold rebuild, also warming all WeakMap caches on `tracked`),
 * then runs `cold.measure(tracked)` a second time (warm cache hit on the exact same `tracked` object).
 * Fails when warm work costs `maxRatio` of cold work or more.
 */
const expectWarmCheaperThanCold = <T>(
  label: string,
  _warm: () => unknown,
  cold: { prepare: () => T; measure: (input: T) => unknown },
  maxRatio = 0.5,
): void => {
  const counter: WorkCounter = { reads: 0, math: 0, extra: 0 };
  const tracked = instrumentWorkInput(cold.prepare(), counter);
  const coldSample = runCountedWork(
    counter,
    () => {
      resetVertexMatchWorkSteps();
      return cold.measure(tracked);
    },
    getLastVertexMatchWorkSteps,
  );
  const warmSample = runCountedWork(
    counter,
    () => {
      resetVertexMatchWorkSteps();
      return cold.measure(tracked);
    },
    getLastVertexMatchWorkSteps,
  );
  const ratio = warmSample.total / Math.max(1, coldSample.total);
  const detail =
    `${label} work(warm)=${warmSample.total} (r=${warmSample.reads},m=${warmSample.math},x=${warmSample.extra}) ` +
    `work(cold)=${coldSample.total} (r=${coldSample.reads},m=${coldSample.math},x=${coldSample.extra}) ` +
    `ratio=${ratio.toFixed(4)} limit=${maxRatio}`;
  console.info(`[work] ${detail}`);
  expect(coldSample.total, `cold side did zero measurable work: ${detail}`).toBeGreaterThan(0);
  expect(ratio, `warm cheaper ${detail}`).toBeLessThan(maxRatio);
};

/**
 * Compacted previews (R30, R32, R33) solve only the constrained vertices, so their cost hardly depends on the length
 * of the polyline: 4x the vertices gives about 1-2. A limit of 8 would let them become linear (about 4) unnoticed, so
 * they use 4^0.8 (about 3): between constant and linear. Losing the compaction makes them linear or worse and fails.
 */
const SUBLINEAR_LIMIT = 4 ** 0.8;
/**
 * R29 and R31 carry a large fixed cost (building the hover graph, the commit), so 4x the vertices gives only about 2-4.
 * With the default limit 8 a quadratic regression (4x that, 8-16) would land on the limit. They use 4^1.25 (about
 * 5.7): above what they measure, below what a quadratic regression gives.
 */
const NEAR_CONSTANT_LIMIT = 4 ** 1.25;
/** #85: the dual-tree ring search is measured at sizes 64x apart (see there). */
const RING_SIZES: readonly [number, number] = [64, 4096];
const RING_LIMIT = (4096 / 64) ** 1.8;
/** AUTOCONSTRAINT is pairwise (quadratic) by design: 4x the lines may cost up to 4^2.5, halfway to cubic. */
const AUTOCONSTRAINT_PAIRWISE_LIMIT = 4 ** 2.5;
/** Runs AUTOCONSTRAINT on the whole drawing and returns the patched document. */
const autoConstrainAll = (d: CadDocument): CadDocument => {
  const cmd = startCommand('AUTOCONSTRAINT', d, new Set());
  expect(cmd.docPatch).toBeDefined();
  return cmd.docPatch!(d);
};

describe('Dynamic live constraint inference while drawing', () => {
  it('toggles CONSTRAINTINFER and activates showConstraints + autoDimConstraints', () => {
    const doc = createBlankDocument();
    expect(doc.settings.inferConstraints).toBeFalsy();
    const onRes = applyDraftingToggle('CONSTRAINTINFER', 'ON', doc);
    const enabled = onRes.docPatch!(doc);
    expect(enabled.settings.inferConstraints).toBe(true);
    expect(enabled.settings.showConstraints).toBe(true);
    expect(enabled.settings.autoDimConstraints).toBe(true);

    const offRes = applyDraftingToggle('CONSTRAINTINFER', 'OFF', enabled);
    const disabled = offRes.docPatch!(enabled);
    expect(disabled.settings.inferConstraints).toBe(false);
  });

  it('magnetically aligns near-horizontal and near-vertical LINE previews and respects Ctrl suppression', () => {
    const doc = createBlankDocument();
    doc.settings.inferConstraints = true;

    // ~2 degrees off horizontal -> snaps to exact y = 10 and emits 'horizontal'
    const hRes = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 10)],
      basePoint: pt(0, 10),
      cursorWorld: pt(100, 13),
      snap: null,
      doc,
      zoom: 2,
    });
    expect(hRes.point.y).toBeCloseTo(10, 6);
    expect(hRes.point.x).toBeCloseTo(100, 6);
    expect(hRes.inferred.some((c) => c.kind === 'horizontal')).toBe(true);
    expect(hRes.guides.length).toBeGreaterThan(0);

    // ~2 degrees off vertical -> snaps to exact x = 25 and emits 'vertical'
    const vRes = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(25, 0)],
      basePoint: pt(25, 0),
      cursorWorld: pt(27.5, 100),
      snap: null,
      doc,
      zoom: 2,
    });
    expect(vRes.point.x).toBeCloseTo(25, 6);
    expect(vRes.inferred.some((c) => c.kind === 'vertical')).toBe(true);

    // Holding Ctrl suppresses inference completely
    const supRes = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 10)],
      basePoint: pt(0, 10),
      cursorWorld: pt(100, 13),
      snap: null,
      doc,
      zoom: 2,
      suppressed: true,
    });
    expect(supRes.point).toEqual(pt(100, 13));
    expect(supRes.inferred).toEqual([]);
  });

  it('infers perpendicular to an angled connected line and concentric on circle center snap', () => {
    const doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    const angled = mkLine('l1', 0, 0, 100, 100); // 45 degrees
    const c1 = mkCircle('c1', 200, 200, 30);
    doc.entities = [angled, c1];

    // Starting at (100,100), drawing near 135 degrees (perpendicular to 45 deg)
    const perpRes = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(100, 100)],
      basePoint: pt(100, 100),
      cursorWorld: pt(48, 150),
      snap: null,
      doc,
      zoom: 2,
    });
    expect(perpRes.inferred.some((c) => c.kind === 'coincident' && c.targetEntityId === 'l1')).toBe(true);
    expect(perpRes.inferred.some((c) => c.kind === 'perpendicular' && c.targetEntityId === 'l1')).toBe(true);

    // Snap onto circle center emits entityId and infers concentric
    const centerSnap = resolveSnap(pt(201, 200), doc, 2, null, []);
    expect(centerSnap.kind).toBe('center');
    expect(centerSnap.entityId).toBe('c1');

    const concRes = inferLiveDrawingConstraints({
      commandName: 'CIRCLE',
      commandStep: 0,
      commandMode: 'CR',
      commandPoints: [],
      basePoint: null,
      cursorWorld: pt(201, 200),
      snap: centerSnap,
      doc,
      zoom: 2,
    });
    expect(concRes.inferred.some((c) => c.kind === 'concentric' && c.targetEntityId === 'c1')).toBe(true);
  });

  it('automatically attaches geometric & dimensional constraints while drawing LINE, RECTANG, CIRCLE, and PLINE', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    doc.settings.autoDimConstraints = true;

    // 1. Draw horizontal line (0,0) -> (100,0) using direct distance entry "100"
    let st = startCommand('LINE', doc, new Set()).nextState!;
    let r = handleCommandPoint(st, pt(0, 0), doc, 2);
    st = r.nextState!;
    r = handleCommandInput(st, '100', doc, pt(50, 0), 2);
    doc = r.docPatch!(doc);
    st = r.nextState!;
    expect(doc.entities).toHaveLength(1);
    expect(doc.constraints?.some((c) => c.kind === 'horizontal')).toBe(true);
    expect(doc.constraints?.some((c) => c.kind === 'distance' && c.targetValue === 100)).toBe(true);

    // 2. Continue chain vertically to (100,60) -> infers vertical + coincident to first line!
    r = handleCommandPoint(st, pt(100, 60), doc, 2);
    doc = r.docPatch!(doc);
    expect(doc.entities).toHaveLength(2);
    expect(doc.constraints?.some((c) => c.kind === 'vertical')).toBe(true);
    expect(doc.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.length === 2)).toBe(true);
    expect(analyzeParametricDof(doc).conflictingConstraintIds).toEqual([]);

    // 3. Draw RECTANG with D (Dimensions 80 x 40) -> infers 2 H, 2 V, horizontalDist=80, verticalDist=40
    st = startCommand('RECTANG', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(200, 0), doc, 2).nextState!;
    st = handleCommandInput(st, 'D', doc, pt(250, 50), 2).nextState!;
    st = handleCommandInput(st, '80', doc, pt(250, 50), 2).nextState!;
    r = handleCommandInput(st, '40', doc, pt(250, 50), 2);
    doc = r.docPatch!(doc);
    const rectEnt = doc.entities[doc.entities.length - 1] as PolylineEntity;
    const rectCons = (doc.constraints ?? []).filter((c) => c.entityIds.includes(rectEnt.id));
    expect(rectCons.filter((c) => c.kind === 'horizontal')).toHaveLength(2);
    expect(rectCons.filter((c) => c.kind === 'vertical')).toHaveLength(2);
    expect(rectCons.some((c) => c.kind === 'horizontalDist' && c.targetValue === 80)).toBe(true);
    expect(rectCons.some((c) => c.kind === 'verticalDist' && c.targetValue === 40)).toBe(true);

    // 4. Draw CIRCLE at (400, 400) with typed radius 25 -> attaches radius=25; then concentric circle R=15
    st = startCommand('CIRCLE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(400, 400), doc, 2).nextState!;
    r = handleCommandInput(st, '25', doc, pt(425, 400), 2);
    doc = r.docPatch!(doc);
    const c1 = doc.entities[doc.entities.length - 1] as CircleEntity;
    expect(doc.constraints?.some((c) => c.kind === 'radius' && c.entityIds[0] === c1.id && c.targetValue === 25)).toBe(true);

    st = startCommand('CIRCLE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(400, 400), doc, 2).nextState!;
    r = handleCommandInput(st, '15', doc, pt(415, 400), 2);
    doc = r.docPatch!(doc);
    const c2 = doc.entities[doc.entities.length - 1] as CircleEntity;
    expect(doc.constraints?.some((c) => c.kind === 'concentric' && c.entityIds.includes(c1.id) && c.entityIds.includes(c2.id))).toBe(true);

    // 5. Ctrl-suppressed line creates zero constraints
    const beforeCount = doc.constraints?.length ?? 0;
    st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(600, 0), doc, 2, { suppressConstraints: true }).nextState!;
    r = handleCommandPoint(st, pt(700, 0), doc, 2, { suppressConstraints: true });
    doc = r.docPatch!(doc);
    expect(doc.constraints?.length ?? 0).toBe(beforeCount);

    // Entire drawing solves cleanly with zero conflicts!
    const solved = solveConstraintsSafe(doc);
    expect(solved.rolledBack).toBe(false);
    expect(solved.converged).toBe(true);
  });
});

describe('Direct interactive canvas constraint commands (GC* / DC*)', () => {
  it('applies GCHORIZONTAL and GCCOINCIDENT directly via canvas clicks and keeps object-pick mode active', () => {
    let doc = createBlankDocument();
    const l1 = mkLine('l1', 0, 0, 100, 8);
    const l2 = mkLine('l2', 110, 12, 110, 80);
    doc.entities = [l1, l2];

    const startH = startCommand('GCHORIZONTAL', doc, new Set());
    expect(startH.nextState).not.toBeNull();
    expect(isObjectPickStep(startH.nextState)).toBe(true);

    const clickH = handleCommandPoint(startH.nextState!, pt(50, 4), doc, 5);
    doc = clickH.docPatch!(doc);
    expect(clickH.nextState?.name).toBe('GCHORIZONTAL'); // stays active for continuous clicks
    expect(doc.settings.showConstraints).toBe(true);
    const hLine = doc.entities[0] as LineEntity;
    expect(hLine.p1.y).toBeCloseTo(hLine.p2.y, 4);

    // GCCOINCIDENT clicks near l1.p2 and l2.p1 -> snaps them together with exact pointIndices [1, 0]
    const startCoinc = startCommand('GCCOINCIDENT', doc, new Set());
    const c1 = handleCommandPoint(startCoinc.nextState!, pt(98, hLine.p2.y), doc, 5);
    const c2 = handleCommandPoint(c1.nextState!, pt(110, 14), doc, 5);
    doc = c2.docPatch!(doc);
    const coinc = doc.constraints?.find((c) => c.kind === 'coincident');
    expect(coinc?.pointIndices).toEqual([1, 0]);
    const after1 = doc.entities[0] as LineEntity;
    const after2 = doc.entities[1] as LineEntity;
    expect(dist(after1.p2, after2.p1)).toBeLessThan(1e-5);
  });

  it('applies DCDISTANCE and DCRADIUS interactively with measured default and custom value/formula', () => {
    let doc = createBlankDocument();
    doc.entities = [mkLine('l1', 0, 0, 50, 0), mkCircle('c1', 100, 100, 20)];
    doc.parameters = [{ name: 'W', expression: '120', value: 120 }];

    const startD = startCommand('DCDISTANCE', doc, new Set());
    expect(isObjectPickStep(startD.nextState)).toBe(true);
    const picked = handleCommandPoint(startD.nextState!, pt(25, 0), doc, 5);
    expect(picked.nextState?.numbers?.[0]).toBeCloseTo(50, 4);
    const appliedD = handleCommandInput(picked.nextState!, 'W', doc, null, 5);
    doc = appliedD.docPatch!(doc);
    const drivenLine = doc.entities[0] as LineEntity;
    expect(dist(drivenLine.p1, drivenLine.p2)).toBeCloseTo(120, 4);

    const startR = startCommand('DCRADIUS', doc, new Set(['c1']));
    expect(isObjectPickStep(startR.nextState)).toBe(false); // VALUE step
    const appliedR = handleCommandInput(startR.nextState!, '35', doc, null, 5);
    doc = appliedR.docPatch!(doc);
    expect((doc.entities[1] as CircleEntity).radius).toBeCloseTo(35, 4);
  });
});

describe('Priority-driven grip drag solving, orphan pruning & badge hit-testing', () => {
  it('pulls connected free neighbor when dragging the second entity in a coincident constraint while respecting fix', () => {
    const l1 = mkLine('l1', 0, 0, 100, 0);
    const l2 = mkLine('l2', 140, 20, 140, 80); // user dragged l2's start from (100,0) to (140,20)
    const coinc: ParametricConstraint = {
      id: 'c1',
      category: 'geometric',
      kind: 'coincident',
      entityIds: ['l1', 'l2'],
      pointIndices: [1, 0],
    };
    const doc = { ...createBlankDocument(), entities: [l1, l2], constraints: [coinc] };

    // With priorityEntityIds = {'l2'}, l1's endpoint follows l2 instead of l2 snapping back!
    const dragged = solveConstraints(doc, 40, 1e-6, { priorityEntityIds: new Set(['l2']) });
    expect(dragged.converged).toBe(true);
    const out1 = dragged.doc.entities[0] as LineEntity;
    const out2 = dragged.doc.entities[1] as LineEntity;
    expect(dist(out1.p2, pt(140, 20))).toBeLessThan(1e-4);
    expect(dist(out2.p1, pt(140, 20))).toBeLessThan(1e-4);

    // If l1 is fixed, l1 must NEVER move even when l2 is prioritized!
    const fixedDoc = {
      ...doc,
      constraints: [coinc, { id: 'f1', category: 'geometric' as const, kind: 'fix' as const, entityIds: ['l1'] }],
    };
    const resFixed = solveConstraints(fixedDoc, 40, 1e-6, { priorityEntityIds: new Set(['l2']) });
    expect((resFixed.doc.entities[0] as LineEntity).p2).toEqual(pt(100, 0));
    expect(dist((resFixed.doc.entities[1] as LineEntity).p1, pt(100, 0))).toBeLessThan(1e-4);
  });

  it('prunes orphaned constraints on ERASE so solver stays healthy', () => {
    let doc = createBlankDocument();
    doc.entities = [mkLine('l1', 0, 0, 100, 0), mkLine('l2', 100, 0, 100, 50)];
    doc.constraints = [
      { id: 'c1', category: 'geometric', kind: 'horizontal', entityIds: ['l1'] },
      { id: 'c2', category: 'geometric', kind: 'coincident', entityIds: ['l1', 'l2'], pointIndices: [1, 0] },
    ];
    const eraseRes = startCommand('ERASE', doc, new Set(['l2']));
    doc = eraseRes.docPatch!(doc);
    expect(doc.entities.map((e) => e.id)).toEqual(['l1']);
    expect(doc.constraints?.map((c) => c.id)).toEqual(['c1']);
    expect(solveConstraintsSafe(doc).rolledBack).toBe(false);

    // Direct prune helper test
    const pruned = pruneOrphanedConstraints({
      ...doc,
      constraints: [...(doc.constraints ?? []), { id: 'orphan', category: 'geometric', kind: 'vertical', entityIds: ['gone'] }],
    });
    expect(pruned.constraints?.map((c) => c.id)).toEqual(['c1']);
  });

  it('computes applicable quick constraints, default values, and clickable badge layout boxes', () => {
    const l1 = mkLine('l1', 0, 0, 100, 0);
    const l2 = mkLine('l2', 0, 50, 100, 50);
    const c1 = mkCircle('c1', 200, 0, 25);

    expect(computeApplicableConstraints([l1]).map((o) => o.kind)).toContain('horizontal');
    expect(computeApplicableConstraints([l1, l2]).map((o) => o.kind)).toContain('parallel');
    expect(computeApplicableConstraints([c1]).map((o) => o.kind)).toContain('radius');
    expect(measureConstraintDefaultValue('distance', [l1])).toBeCloseTo(100, 5);
    expect(measureConstraintDefaultValue('diameter', [c1])).toBeCloseTo(50, 5);

    const doc = createBlankDocument();
    doc.entities = [l1];
    doc.constraints = [
      { id: 'h1', category: 'geometric', kind: 'horizontal', entityIds: ['l1'] },
      { id: 'd1', category: 'dimensional', kind: 'distance', entityIds: ['l1'], targetValue: 100 },
    ];
    const hits = layoutConstraintBadges(doc, (p) => ({ x: 400 + p.x * 2, y: 300 - p.y * 2 }), 2);
    expect(hits).toHaveLength(2);
    expect(hits[0].text).toBe('H');
    expect(hits[1].text).toBe('d=100.00');
    expect(hits[1].x).toBeGreaterThan(hits[0].x + hits[0].w);

    // Ensure createInferredConstraintsForNewEntity never emits conflicts on redundant setups
    doc.settings.inferConstraints = true;
    const dup = createInferredConstraintsForNewEntity(doc, l1);
    expect(dup.some((c) => c.kind === 'horizontal')).toBe(false);
  });
});

describe('Council R1 regression suite: modify priority, TRACE/BEDIT isolation, UCS/angle sign, parity & safety', () => {
  it('MOVE on an auto-constrained line keeps moved geometry exact when changed IDs get priority', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;

    // Draw horizontal A=(0,0)->(100,0) and vertical B=(100,0)->(100,50) with inferred coincident[A,B]
    let st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 0), doc, 2).nextState!;
    let r = handleCommandPoint(st, pt(100, 0), doc, 2);
    doc = r.docPatch!(doc);
    st = r.nextState!;
    r = handleCommandPoint(st, pt(100, 50), doc, 2);
    doc = r.docPatch!(doc);
    const [lineA, lineB] = doc.entities as LineEntity[];
    expect(doc.constraints?.some((c) => c.kind === 'coincident' && c.entityIds[0] === lineA.id && c.entityIds[1] === lineB.id)).toBe(true);

    // MOVE B by (+30, +20), then solve with changed entity IDs prioritized (exact App commitDocChange behavior)
    let mv = startCommand('MOVE', doc, new Set([lineB.id])).nextState!;
    mv = handleCommandPoint(mv, pt(0, 0), doc, 2).nextState!;
    const mvRes = handleCommandPoint(mv, pt(30, 20), doc, 2);
    const movedDoc = mvRes.docPatch!(doc);
    const prevById = new Map(doc.entities.map((e) => [e.id, e]));
    const changedIds = new Set(movedDoc.entities.filter((e) => prevById.get(e.id) !== e).map((e) => e.id));
    expect(changedIds.has(lineB.id)).toBe(true);

    const solved = solveConstraintsSafe(movedDoc, { priorityEntityIds: changedIds });
    expect(solved.rolledBack).toBe(false);
    const outA = solved.doc.entities[0] as LineEntity;
    const outB = solved.doc.entities[1] as LineEntity;
    // B stayed exactly where moved (length 50, at x=130, y=20..70) and A followed to keep coincident & horizontal!
    expect(outB.p1.x).toBeCloseTo(130, 4);
    expect(outB.p1.y).toBeCloseTo(20, 4);
    expect(outB.p2.x).toBeCloseTo(130, 4);
    expect(outB.p2.y).toBeCloseTo(70, 4);
    expect(dist(outB.p1, outB.p2)).toBeCloseTo(50, 4);
    expect(dist(outA.p2, outB.p1)).toBeLessThan(1e-4);
    expect(outA.p1.y).toBeCloseTo(outA.p2.y, 4);
  });

  it('transfers horizontal rules on EXPLODE, folds coincident endpoints on JOIN, keeps horizontal pieces after BREAK and captures erasedConstraints on ERASE', () => {
    let doc = createBlankDocument();
    const pl: PolylineEntity = {
      ...base,
      id: 'pl1',
      type: 'polyline',
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50)],
      closed: false,
    };
    doc.entities = [pl];
    doc.constraints = [{ id: 'c_h', category: 'geometric', kind: 'horizontal', entityIds: ['pl1'], pointIndices: [0] }];

    // EXPLODE moves the horizontal rule to the first edge, removing the destroyed polyline ID.
    const expRes = startCommand('EXPLODE', doc, new Set(['pl1']));
    const afterExp = expRes.docPatch!(doc);
    expect(afterExp.constraints).toEqual([{ ...doc.constraints[0], entityIds: [afterExp.entities[0].id], pointIndices: [0, 1] }]);
    expect(afterExp.entities[0]).toMatchObject({ type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
    expect(solveConstraintsSafe(afterExp).rolledBack).toBe(false);

    // The two coincident endpoints now share one vertex.
    const l1 = mkLine('j1', 0, 0, 50, 0);
    const l2 = mkLine('j2', 50, 0, 100, 0);
    const joinDoc = {
      ...createBlankDocument(),
      entities: [l1, l2],
      constraints: [
        { id: 'cj1', category: 'geometric' as const, kind: 'coincident' as const, entityIds: ['j1', 'j2'], pointIndices: [1, 0] },
      ],
    };
    const joinRes = startCommand('JOIN', joinDoc, new Set(['j1', 'j2']));
    const afterJoin = joinRes.docPatch!(joinDoc);
    expect(afterJoin.constraints ?? []).toHaveLength(0);
    expect(afterJoin.entities[0]).toMatchObject({ type: 'polyline', vertices: [pt(0, 0), pt(50, 0), pt(100, 0)] });

    // Both pieces still satisfy the horizontal rule. Each must reference its own line.
    const brkDoc = {
      ...createBlankDocument(),
      entities: [mkLine('b1', 0, 0, 100, 0)],
      constraints: [{ id: 'cb1', category: 'geometric' as const, kind: 'horizontal' as const, entityIds: ['b1'] }],
    };
    let brk = startCommand('BREAK', brkDoc, new Set()).nextState!;
    brk = handleCommandPoint(brk, pt(30, 0), brkDoc, 3).nextState!;
    const brkRes = handleCommandPoint(brk, pt(60, 0), brkDoc, 3);
    const afterBrk = brkRes.docPatch!(brkDoc);
    expect(afterBrk.entities).toHaveLength(2);
    expect(afterBrk.constraints?.map(c => [c.kind, ...c.entityIds])).toEqual(
      afterBrk.entities.map(e => ['horizontal', e.id]),
    );
    expect(new Set(afterBrk.constraints?.map(c => c.id)).size).toBe(2);

    // ERASE captures erasedConstraints for OOPS restore
    const eraseRes = startCommand('ERASE', brkDoc, new Set(['b1']));
    expect(eraseRes.erasedConstraints?.map((c) => c.id)).toEqual(['cb1']);
  });

  it('prevents TRACE mode from creating dangling constraints in the main drawing', () => {
    const baseDoc = createBlankDocument();
    baseDoc.settings.inferConstraints = true;
    baseDoc.traces = [{ id: 'tr1', name: 'Markup', author: 'Test', createdAt: '2026-01-01T00:00:00Z', visible: true, entities: [] }];
    baseDoc.activeTraceId = 'tr1';

    // Live inference stays silent inside TRACE mode
    const live = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(100, 1),
      snap: null,
      doc: baseDoc,
      zoom: 2,
    });
    expect(live.inferred).toEqual([]);

    // Drawing LINE in TRACE creates no constraints and routing preserves prevDoc.constraints
    let st = startCommand('LINE', baseDoc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 0), baseDoc, 2).nextState!;
    const res = handleCommandPoint(st, pt(100, 0), baseDoc, 2);
    const patched = res.docPatch!(baseDoc);
    expect(patched.constraints ?? []).toHaveLength(0);

    const routed = routeAndProtectActiveTrace(baseDoc, {
      ...patched,
      constraints: [{ id: 'stray', category: 'geometric', kind: 'horizontal', entityIds: [patched.entities[0].id] }],
    });
    expect(routed.blockedBaseEdit).toBe(false);
    expect(routed.doc.constraints ?? []).toHaveLength(0);
    expect(routed.doc.traces?.[0].entities).toHaveLength(1);
  });

  it('preserves exact world angle in rotated UCS, negative polar length, and signed DCANGLE defaults', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    doc.settings.autoDimConstraints = true;
    doc.ucs = { origin: pt(0, 0), rotation: 30 * DEG2RAD };

    // LINE @100<30 in 30°-rotated UCS -> world angle is 60° (must NOT rotate back to 30° on solve!)
    let st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 0), doc, 2).nextState!;
    let r = handleCommandInput(st, '@100<30', doc, pt(50, 50), 2);
    doc = r.docPatch!(doc);
    const solved = solveConstraintsSafe(doc);
    expect(solved.rolledBack).toBe(false);
    const l = solved.doc.entities[0] as LineEntity;
    expect(angleOf(sub(l.p2, l.p1)) * RAD2DEG).toBeCloseTo(60, 3);
    expect(dist(l.p1, l.p2)).toBeCloseTo(100, 3);

    // Negative polar length @-100<0 in World UCS -> world angle is 180° (must NOT flip to 0°!)
    let docNeg = createBlankDocument();
    docNeg.settings.inferConstraints = true;
    docNeg.settings.autoDimConstraints = true;
    let stN = startCommand('LINE', docNeg, new Set()).nextState!;
    stN = handleCommandPoint(stN, pt(0, 0), docNeg, 2).nextState!;
    const rN = handleCommandInput(stN, '@-100<0', docNeg, pt(50, 0), 2);
    docNeg = solveConstraintsSafe(rN.docPatch!(docNeg)).doc;
    const lNeg = docNeg.entities[0] as LineEntity;
    expect(lNeg.p2.x).toBeCloseTo(-100, 3);

    // DCANGLE default preserves signed angle (-33.69° stays -33.69°, never flips to +33.69°!)
    const a1 = mkLine('a1', 0, 0, 100, 0);
    const a2 = mkLine('a2', 0, 0, 90, -60); // atan2(-60, 90) = -33.6900675°
    const angDoc = { ...createBlankDocument(), entities: [a1, a2] };
    const measured = measureConstraintDefaultValue('angle', [a1, a2]);
    expect(measured).toBeCloseTo(-33.6900675, 4);
    const dcStart = startCommand('DCANGLE', angDoc, new Set(['a1', 'a2']));
    const dcApply = handleCommandInput(dcStart.nextState!, '', angDoc, null, 2);
    const afterAng = dcApply.docPatch!(angDoc);
    const outA2 = afterAng.entities[1] as LineEntity;
    expect(outA2.p2.y).toBeCloseTo(-60, 3);
  });

  it('commits previewed hover-parallel, RECTANG corner-2 coincidence, PLINE dims/Ctrl suppression, and geometric circle tangency', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    doc.settings.autoDimConstraints = true;
    const refLine = mkLine('ref', 0, 0, 100, 60); // ~30.96° angled
    const c1 = mkCircle('c1', 300, 300, 20);
    doc.entities = [refLine, c1];

    // 1. Hover-parallel LINE preview -> commit attaches 'parallel'
    const infPar = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 100)],
      basePoint: pt(0, 100),
      cursorWorld: pt(100, 161),
      snap: null,
      doc,
      zoom: 2,
      hoveredLine: refLine,
    });
    expect(infPar.inferred.some((p) => p.kind === 'parallel' && p.targetEntityId === 'ref')).toBe(true);
    let st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 100), doc, 2).nextState!;
    const parRes = handleCommandPoint(st, infPar.point, doc, 2, { inferredPreviews: infPar.inferred });
    doc = parRes.docPatch!(doc);
    expect(doc.constraints?.some((c) => c.kind === 'parallel' && c.entityIds.includes('ref'))).toBe(true);

    // 2. PLINE with segment 0 direct distance 80, segment 1 Ctrl-suppressed -> only seg 0 gets H + distance=80
    let plSt = startCommand('PLINE', doc, new Set()).nextState!;
    plSt = handleCommandPoint(plSt, pt(0, 300), doc, 2).nextState!;
    plSt = handleCommandInput(plSt, '80', doc, pt(80, 300), 2).nextState!;
    plSt = handleCommandPoint(plSt, pt(80, 350), doc, 2, { suppressConstraints: true }).nextState!;
    const plDone = handleCommandInput(plSt, '', doc, null, 2);
    doc = plDone.docPatch!(doc);
    const newPl = doc.entities[doc.entities.length - 1] as PolylineEntity;
    const plCons = (doc.constraints ?? []).filter((c) => c.entityIds.includes(newPl.id));
    expect(plCons.some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 0)).toBe(true);
    expect(plCons.some((c) => c.kind === 'distance' && c.targetValue === 80)).toBe(true);
    expect(plCons.some((c) => c.kind === 'vertical' && c.pointIndices?.[0] === 1)).toBe(false);

    // 3. Circle drawn with non-tangent snap on c1 does NOT attach false tangent; geometrically tangent circle DOES
    const nonTanCircle = mkCircle('c_bad', 310, 300, 30); // center dist = 10, |R1-R2|=10 wait -> make dist=15 so neither R1+R2=50 nor |R1-R2|=10!
    nonTanCircle.center = pt(315, 300);
    const badCons = createInferredConstraintsForNewEntity(
      { ...doc, entities: [...doc.entities, nonTanCircle] },
      nonTanCircle,
      { endSnap: { kind: 'tangent', point: pt(320, 300), label: 'Tangent', guides: [], entityId: 'c1' } },
    );
    expect(badCons.some((c) => c.kind === 'tangent')).toBe(false);

    const goodTanCircle = mkCircle('c_ok', 350, 300, 30); // center dist = 50 === 20 + 30!
    const okCons = createInferredConstraintsForNewEntity(
      { ...doc, entities: [...doc.entities, goodTanCircle] },
      goodTanCircle,
      { endSnap: { kind: 'tangent', point: pt(320, 300), label: 'Tangent', guides: [], entityId: 'c1' } },
    );
    expect(okCons.some((c) => c.kind === 'tangent' && c.entityIds.includes('c1'))).toBe(true);
  });

  it('keeps locked-layer entities immutable during parametric solve and snaps duplicate-vertex polylines accurately', () => {
    const doc = createBlankDocument();
    doc.layers.push({ name: 'LOCKED_REF', color: '#888888', visible: true, locked: true, frozen: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    const lockedLine: LineEntity = { ...mkLine('l_lock', 0, 0, 100, 0), layer: 'LOCKED_REF' };
    const freeLine = mkLine('l_free', 140, 25, 140, 80);
    const coinc: ParametricConstraint = {
      id: 'c_lock',
      category: 'geometric',
      kind: 'coincident',
      entityIds: ['l_lock', 'l_free'],
      pointIndices: [1, 0],
    };
    doc.entities = [lockedLine, freeLine];
    doc.constraints = [coinc];

    // Even when freeLine has priority, lockedLine MUST NOT move!
    const solved = solveConstraints(doc, 40, 1e-6, { priorityEntityIds: new Set(['l_free']) });
    expect((solved.doc.entities[0] as LineEntity).p2).toEqual(pt(100, 0));
    expect(dist((solved.doc.entities[1] as LineEntity).p1, pt(100, 0))).toBeLessThan(1e-4);

    // Duplicate-vertex polyline snap returns exact vertex index (pc.index, not segIdx)
    const dupPl: PolylineEntity = {
      ...base,
      id: 'dup_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(0, 0), pt(100, 0), pt(100, 50)], // vertex 0 and 1 duplicate!
      closed: false,
    };
    const snapDoc = { ...createBlankDocument(), entities: [dupPl] };
    const s = resolveSnap(pt(100, 50), snapDoc, 2, null, []);
    expect(s.kind).toBe('endpoint');
    expect(s.entityId).toBe('dup_pl');
    expect(s.pointIndex).toBe(3);

    // Connected component extraction & WeakMap DOF cache sanity
    const comp = extractConstraintComponent(doc, ['l_free']);
    expect(comp.entityIds.has('l_lock')).toBe(true);
    expect(comp.entityIds.has('l_free')).toBe(true);
    expect(getCachedParametricDof(doc)).toBe(getCachedParametricDof(doc));
  });

  it('filters incompatible entities in GC*/DC*, rejects duplicates, preserves GCSYMMETRIC order, and persists settings in .f2d', () => {
    let doc = createBlankDocument();
    const l1 = mkLine('l1', 0, 0, 50, 0);
    const l2 = mkLine('l2', 0, 40, 50, 40);
    const axis = mkLine('axis', 0, 20, 50, 20);
    const txt: TextEntity = {
      ...base,
      id: 't1',
      type: 'text',
      position: pt(25, 0),
      text: 'NOTE',
      height: 5,
      rotation: 0,
      align: 'left',
    };
    doc.entities = [txt, l1, l2, axis];

    // GCHORIZONTAL skips incompatible text entity when clicking near text/line overlap
    const hStart = startCommand('GCHORIZONTAL', doc, new Set()).nextState!;
    const hClick = handleCommandPoint(hStart, pt(25, 0), doc, 5);
    doc = hClick.docPatch!(doc);
    expect(doc.constraints?.every((c) => c.entityIds[0] === 'l1')).toBe(true);

    // Clicking l1 again for GCHORIZONTAL rejects duplicate
    const hDup = handleCommandPoint(hClick.nextState!, pt(25, 0), doc, 5);
    const docAfterDup = hDup.docPatch ? hDup.docPatch(doc) : doc;
    expect(docAfterDup.constraints?.filter((c) => c.kind === 'horizontal' && c.entityIds[0] === 'l1')).toHaveLength(1);

    // GCSYMMETRIC preserves Set iteration order [l1, l2, axis] (axis last!)
    const symRes = startCommand('GCSYMMETRIC', doc, new Set(['l1', 'l2', 'axis']));
    const symDoc = symRes.docPatch!(doc);
    const symCon = symDoc.constraints?.find((c) => c.kind === 'symmetric');
    expect(symCon?.entityIds).toEqual(['l1', 'l2', 'axis']);

    // projectIO round-trip preserves inferConstraints & autoDimConstraints
    doc.settings.inferConstraints = true;
    doc.settings.autoDimConstraints = false;
    const loaded = deserializeProject(serializeProject(doc), 'roundtrip');
    expect(loaded.settings.inferConstraints).toBe(true);
    expect(loaded.settings.autoDimConstraints).toBe(false);
  });
});

describe('Council R2 regression suite: ROTATE collapse, REVERSE remap, TRACE/GCFIX, solver & parity', () => {
  it('ROTATE 90° on an inferred horizontal line never collapses its length to zero', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    let st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 0), doc, 2).nextState!;
    doc = handleCommandPoint(st, pt(10, 0), doc, 2).docPatch!(doc);
    const lineId = doc.entities[0].id;
    expect(doc.constraints?.some((c) => c.kind === 'horizontal')).toBe(true);

    let rot = startCommand('ROTATE', doc, new Set([lineId])).nextState!;
    rot = handleCommandPoint(rot, pt(0, 0), doc, 2).nextState!;
    const rotatedDoc = handleCommandInput(rot, '90', doc, pt(0, 10), 2).docPatch!(doc);
    const solved = solveConstraintsSafe(rotatedDoc, { priorityEntityIds: new Set([lineId]) });
    expect(solved.rolledBack).toBe(false);
    const out = solved.doc.entities[0] as LineEntity;
    expect(dist(out.p1, out.p2)).toBeCloseTo(10, 4);
    // gns-parametrisk-01: the line stays where ROTATE put it (vertical) and its Horizontal rule turned Vertical with
    // it; before, the re-solve swung it back to horizontal.
    expect(out.p1.x).toBeCloseTo(out.p2.x, 4);
    expect(solved.doc.constraints?.map((c) => c.kind)).toEqual(['vertical']);
  });

  it('REVERSE remaps coincident constraint pointIndices so connected neighbors do not jump', () => {
    let doc = createBlankDocument();
    doc.settings.inferConstraints = true;
    let st = startCommand('LINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, pt(0, 0), doc, 2).nextState!;
    let r = handleCommandPoint(st, pt(10, 0), doc, 2);
    doc = r.docPatch!(doc);
    st = r.nextState!;
    doc = handleCommandPoint(st, pt(10, 15), doc, 2).docPatch!(doc);
    const [l1, l2] = doc.entities as LineEntity[];

    const revRes = startCommand('REVERSE', doc, new Set([l1.id]));
    const afterRev = revRes.docPatch!(doc);
    const solved = solveConstraintsSafe(afterRev);
    expect(solved.rolledBack).toBe(false);
    const out2 = solved.doc.entities.find((e) => e.id === l2.id) as LineEntity;
    // l2 must stay exactly at x=10, y=0..15 (zero displacement!)
    expect(out2.p1.x).toBeCloseTo(10, 5);
    expect(out2.p1.y).toBeCloseTo(0, 5);
    expect(out2.p2.x).toBeCloseTo(10, 5);
    expect(out2.p2.y).toBeCloseTo(15, 5);
  });

  it('blocks GCFIX and constraint-only mutations while TRACE mode is active', () => {
    const doc = createBlankDocument();
    doc.entities = [mkLine('l1', 0, 0, 50, 0)];
    doc.traces = [{ id: 'tr1', name: 'Markup', author: 'Test', createdAt: '2026-01-01T00:00:00Z', visible: true, entities: [] }];
    doc.activeTraceId = 'tr1';

    const gcFix = startCommand('GCFIX', doc, new Set());
    expect(gcFix.nextState).toBeNull();
    expect(gcFix.docPatch).toBeUndefined();

    // Even if a patch directly attempts to add a constraint while TRACE is active, routeAndProtectActiveTrace blocks it!
    const blocked = routeAndProtectActiveTrace(doc, {
      ...doc,
      constraints: [{ id: 'c_fix', category: 'geometric', kind: 'fix', entityIds: ['l1'] }],
    });
    expect(blocked.blockedBaseEdit).toBe(true);
    expect(blocked.doc.constraints ?? []).toHaveLength(0);
  });

  it('solves self-perpendicular polylines cleanly, deduplicates DOF constraintIds, treats locked layers as fixed, and caps linear component BFS', () => {
    const poly: PolylineEntity = {
      ...base,
      id: 'p1',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 10), pt(1, 20)],
      closed: false,
    };
    const selfPerp: ParametricConstraint = {
      id: 'sp1',
      category: 'geometric',
      kind: 'perpendicular',
      entityIds: ['p1', 'p1'],
      pointIndices: [0, 1],
    };
    const doc = { ...createBlankDocument(), entities: [poly], constraints: [selfPerp] };
    const solved = solveConstraints(doc);
    expect(solved.converged).toBe(true);
    const out = solved.doc.entities[0] as PolylineEntity;
    const v0 = sub(out.vertices[1], out.vertices[0]);
    const v1 = sub(out.vertices[2], out.vertices[1]);
    expect(Math.abs(v0.x * v1.x + v0.y * v1.y)).toBeLessThan(1e-4);

    // DOF deduplicates self-constraint IDs
    const dof = analyzeParametricDof(solved.doc);
    expect(dof.entities['p1'].constraintIds).toEqual(['sp1']);

    // Locked-layer entity reports remainingDof = 0 (matching solver.ts!)
    const lockDoc = createBlankDocument();
    lockDoc.layers.push({ name: 'LOCKED', color: '#888888', visible: true, locked: true, frozen: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    lockDoc.entities = [{ ...mkLine('lk', 0, 0, 50, 0), layer: 'LOCKED' }];
    lockDoc.constraints = [{ id: 'ch', category: 'geometric', kind: 'horizontal', entityIds: ['lk'] }];
    expect(analyzeParametricDof(lockDoc).entities['lk'].remainingDof).toBe(0);

    // Linear component extraction respects early-abort cap
    const chainDoc = createBlankDocument();
    const chainEnts: LineEntity[] = [];
    const chainCons: ParametricConstraint[] = [];
    for (let i = 0; i < 40; i++) {
      chainEnts.push(mkLine(`n${i}`, i * 10, 0, (i + 1) * 10, 0));
      if (i > 0) {
        chainCons.push({ id: `cc${i}`, category: 'geometric', kind: 'coincident', entityIds: [`n${i - 1}`, `n${i}`], pointIndices: [1, 0] });
      }
    }
    chainDoc.entities = chainEnts;
    chainDoc.constraints = chainCons;
    const capped = extractConstraintComponent(chainDoc, ['n0'], 10);
    expect(capped.exceededCap).toBe(true);
    expect(capped.constraints.length).toBeLessThanOrEqual(11);
  });

  it('enforces PLINE preview/commit parity, Ctrl suppression on LINE/PLINE, tiny rotated UCS polar angles, and ARC SER endSnap', () => {
    // 1. Tiny rotated UCS (0.04°) with @10<0 must preserve exact rotated world angle instead of snapping to World H!
    let ucsDoc = createBlankDocument();
    ucsDoc.settings.inferConstraints = true;
    ucsDoc.settings.autoDimConstraints = true;
    ucsDoc.ucs = { origin: pt(0, 0), rotation: 0.04 * DEG2RAD };
    let lst = startCommand('LINE', ucsDoc, new Set()).nextState!;
    lst = handleCommandPoint(lst, pt(0, 0), ucsDoc, 2).nextState!;
    const ucsLineDoc = handleCommandInput(lst, '@10<0', ucsDoc, pt(10, 0), 2).docPatch!(ucsDoc);
    const solvedUcs = solveConstraintsSafe(ucsLineDoc);
    const outUcs = solvedUcs.doc.entities[0] as LineEntity;
    expect(outUcs.p2.y).toBeCloseTo(10 * Math.sin(0.04 * DEG2RAD), 5);
    expect(ucsLineDoc.constraints?.some((c) => c.kind === 'horizontal')).toBe(false);
    expect(ucsLineDoc.constraints?.some((c) => c.kind === 'angle')).toBe(true);

    // 2. LINE with Ctrl held on click 1 suppresses start coincidence; PLINE with Ctrl on final click suppresses end coincidence
    let ctrlDoc = createBlankDocument();
    ctrlDoc.settings.inferConstraints = true;
    ctrlDoc.entities = [mkLine('anchor', 0, 0, 50, 0)];
    let s1 = startCommand('LINE', ctrlDoc, new Set()).nextState!;
    s1 = handleCommandPoint(s1, pt(50, 0), ctrlDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(50, 0), label: 'Endpoint', guides: [], entityId: 'anchor', pointIndex: 1 },
      suppressConstraints: true,
    }).nextState!;
    const lineAfterCtrlStart = handleCommandPoint(s1, pt(100, 30), ctrlDoc, 2).docPatch!(ctrlDoc);
    expect(lineAfterCtrlStart.constraints?.some((c) => c.kind === 'coincident')).toBe(false);

    let p1 = startCommand('PLINE', ctrlDoc, new Set()).nextState!;
    p1 = handleCommandPoint(p1, pt(0, 50), ctrlDoc, 2).nextState!;
    p1 = handleCommandPoint(p1, pt(50, 0), ctrlDoc, 2, { suppressConstraints: true }).nextState!;
    const plAfterCtrlEnd = handleCommandInput(p1, '', ctrlDoc, null, 2).docPatch!(ctrlDoc);
    expect(plAfterCtrlEnd.constraints?.some((c) => c.kind === 'coincident')).toBe(false);

    // 3. PLINE segment 13 (index 12) does NOT show preview H badge and PLINE never shows tangent badge
    const verts13 = Array.from({ length: 13 }, (_, i) => pt(i * 10, (i % 2) * 5));
    const seg13Prev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 13,
      commandMode: 'line',
      commandPoints: [],
      polyVerts: verts13,
      basePoint: verts13[12],
      cursorWorld: pt(150, 0),
      snap: null,
      doc: ctrlDoc,
      zoom: 2,
    });
    expect(seg13Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    const tanPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 1,
      commandMode: 'line',
      commandPoints: [],
      polyVerts: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(20, 20),
      snap: { kind: 'tangent', point: pt(20, 20), label: 'Tangent', guides: [], entityId: 'c1' },
      doc: { ...ctrlDoc, entities: [...ctrlDoc.entities, mkCircle('c1', 20, 10, 10)] },
      zoom: 2,
    });
    expect(tanPrev.inferred.some((p) => p.kind === 'tangent')).toBe(false);

    // 4. Direct distance entry forwards previewed hover-parallel constraint
    const refAng = mkLine('ref_ang', 0, 0, 100, 60);
    let parDoc = createBlankDocument();
    parDoc.entities = [refAng];
    parDoc.settings.inferConstraints = true;
    parDoc.settings.autoDimConstraints = true;
    const parInf = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 100)],
      basePoint: pt(0, 100),
      cursorWorld: pt(100, 161),
      snap: null,
      doc: parDoc,
      zoom: 2,
      hoveredLine: refAng,
    });
    let parSt = startCommand('LINE', parDoc, new Set()).nextState!;
    parSt = handleCommandPoint(parSt, pt(0, 100), parDoc, 2).nextState!;
    const parDone = handleCommandInput(parSt, '50', parDoc, parInf.point, 2, undefined, {
      inferredPreviews: parInf.inferred,
    });
    parDoc = parDone.docPatch!(parDoc);
    expect(parDoc.constraints?.some((c) => c.kind === 'parallel' && c.entityIds.includes('ref_ang'))).toBe(true);
    expect(parDoc.constraints?.some((c) => c.kind === 'distance' && c.targetValue === 50)).toBe(true);

    // 5. ARC SER preserves step-1 endSnap past >400 entity proximity cutoff
    const bigDoc = createBlankDocument();
    bigDoc.settings.inferConstraints = true;
    bigDoc.settings.autoDimConstraints = true;
    const oldTarget = mkLine('old_target', 100, 0, 120, 0);
    bigDoc.entities = [oldTarget];
    for (let i = 0; i < 450; i++) {
      bigDoc.entities.push(mkLine(`filler_${i}`, 1000 + i * 2, 1000, 1001 + i * 2, 1000));
    }
    let arcSt = startCommand('ARC', bigDoc, new Set()).nextState!;
    arcSt = handleCommandInput(arcSt, 'SER', bigDoc, null, 2).nextState!;
    arcSt = handleCommandPoint(arcSt, pt(0, 0), bigDoc, 2).nextState!;
    arcSt = handleCommandPoint(arcSt, pt(100, 0), bigDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(100, 0), label: 'Endpoint', guides: [], entityId: 'old_target', pointIndex: 0 },
    }).nextState!;
    const arcDone = handleCommandInput(arcSt, '60', bigDoc, null, 2);
    const afterArc = arcDone.docPatch!(bigDoc);
    expect(afterArc.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('old_target'))).toBe(true);
    expect(afterArc.constraints?.some((c) => c.kind === 'radius' && c.targetValue === 60)).toBe(true);
  });
});

describe('Council R3 regression suite: REVERSE angle/implicit-edge/FIX/SPLINEDIT, doc-order component, DOF & Ctrl parity', () => {
  it('REVERSE preserves exact geometry for angle-constrained lines, implicit-edge polylines, FIX entities, and SPLINEDIT Reverse', () => {
    // 1. Line A fixed, Line B coincident at 0/0 with 30° angle to A -> REVERSE B keeps length & angle intact!
    const lA = mkLine('lA', 0, 0, 10, 0);
    const lB = mkLine('lB', 0, 0, 10 * Math.cos(30 * DEG2RAD), 10 * Math.sin(30 * DEG2RAD));
    let angDoc = createBlankDocument();
    angDoc.entities = [lA, lB];
    angDoc.constraints = [
      { id: 'fx', category: 'geometric', kind: 'fix', entityIds: ['lA'] },
      { id: 'co', category: 'geometric', kind: 'coincident', entityIds: ['lA', 'lB'], pointIndices: [0, 0] },
      { id: 'an', category: 'dimensional', kind: 'angle', entityIds: ['lA', 'lB'], targetValue: 30, expression: '30' },
    ];
    const revB = startCommand('REVERSE', angDoc, new Set(['lB']));
    const afterRevB = revB.docPatch!(angDoc);
    const solvedB = solveConstraintsSafe(afterRevB);
    expect(solvedB.rolledBack).toBe(false);
    const outB = solvedB.doc.entities.find((e) => e.id === 'lB') as LineEntity;
    expect(dist(outB.p1, outB.p2)).toBeCloseTo(10, 4);
    expect(dist(outB.p2, pt(0, 0))).toBeLessThan(1e-4);

    // 2. Single-entity polar line @10<30 -> REVERSE keeps exact endpoints!
    let polarDoc = createBlankDocument();
    polarDoc.settings.inferConstraints = true;
    polarDoc.settings.autoDimConstraints = true;
    let pst = startCommand('LINE', polarDoc, new Set()).nextState!;
    pst = handleCommandPoint(pst, pt(0, 0), polarDoc, 2).nextState!;
    polarDoc = handleCommandInput(pst, '@10<30', polarDoc, pt(10, 5), 2).docPatch!(polarDoc);
    const pLineId = polarDoc.entities[0].id;
    const revPolar = startCommand('REVERSE', polarDoc, new Set([pLineId])).docPatch!(polarDoc);
    const solvedPolar = solveConstraintsSafe(revPolar);
    expect(solvedPolar.rolledBack).toBe(false);
    const outP = solvedPolar.doc.entities[0] as LineEntity;
    expect(dist(outP.p1, outP.p2)).toBeCloseTo(10, 4);
    expect(outP.p2.x).toBeCloseTo(0, 4);
    expect(outP.p2.y).toBeCloseTo(0, 4);

    // 3. FIX-constrained line is skipped by REVERSE so constraints are never desynced from geometry
    const revFixed = startCommand('REVERSE', angDoc, new Set(['lA']));
    expect(revFixed.docPatch).toBeUndefined();

    // 4. Polyline with implicit edge-0 GCHORIZONTAL (no pointIndices) keeps exact vertices after REVERSE
    const pl: PolylineEntity = {
      ...base,
      id: 'pl_imp',
      type: 'polyline',
      vertices: [pt(0, 0), pt(20, 0), pt(20, 15)],
      closed: false,
    };
    const plDoc = {
      ...createBlankDocument(),
      entities: [pl],
      constraints: [{ id: 'h_imp', category: 'geometric' as const, kind: 'horizontal' as const, entityIds: ['pl_imp'] }],
    };
    const revPl = startCommand('REVERSE', plDoc, new Set(['pl_imp'])).docPatch!(plDoc);
    const solvedPl = solveConstraintsSafe(revPl);
    expect(solvedPl.rolledBack).toBe(false);
    const outPl = solvedPl.doc.entities[0] as PolylineEntity;
    expect(outPl.vertices[0]).toEqual(pt(20, 15));
    expect(outPl.vertices[1]).toEqual(pt(20, 0));
    expect(outPl.vertices[2]).toEqual(pt(0, 0));

    // 5. SPLINEDIT Reverse remaps coincident constraint on spline start endpoint
    const spDoc = createBlankDocument();
    spDoc.entities = [
      { ...base, id: 'sp1', type: 'spline', points: [pt(0, 0), pt(10, 10), pt(20, 0)], closed: false },
      mkLine('ln_s', 0, 0, -10, 0),
    ];
    spDoc.constraints = [
      { id: 'c_sp', category: 'geometric', kind: 'coincident', entityIds: ['sp1', 'ln_s'], pointIndices: [0, 0] },
    ];
    const spEdit = startCommand('SPLINEDIT', spDoc, new Set(['sp1'])).nextState!;
    const spRevDoc = handleCommandInput(spEdit, 'R', spDoc, null, 2).docPatch!(spDoc);
    expect(spRevDoc.constraints?.[0].pointIndices).toEqual([1, 0]);
    const solvedSp = solveConstraintsSafe(spRevDoc);
    expect((solvedSp.doc.entities[1] as LineEntity).p1).toEqual(pt(0, 0));
  });

  it('preserves document constraint order in extractConstraintComponent, counts self-constraint as 1 DOF, and honors Ctrl suppression on LINE preview & CIRCLE center', () => {
    // 1. extractConstraintComponent returns constraints in document order (not BFS discovery order)
    const doc = createBlankDocument();
    doc.entities = [mkLine('a', 0, 0, 10, 0), mkLine('b', 10, 0, 20, 0), mkLine('c', 20, 0, 30, 0)];
    doc.constraints = [
      { id: 'c_first', category: 'geometric', kind: 'coincident', entityIds: ['a', 'b'], pointIndices: [1, 0] },
      { id: 'c_second', category: 'geometric', kind: 'coincident', entityIds: ['b', 'c'], pointIndices: [1, 0] },
    ];
    const compFromC = extractConstraintComponent(doc, ['c']);
    expect(compFromC.constraints.map((x) => x.id)).toEqual(['c_first', 'c_second']);

    // 2. Self-perpendicular polyline removes 1 full DOF (not 0.5)
    const poly: PolylineEntity = {
      ...base,
      id: 'p_self',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    const dofDoc = {
      ...createBlankDocument(),
      entities: [poly],
      constraints: [{ id: 'sp', category: 'geometric' as const, kind: 'perpendicular' as const, entityIds: ['p_self', 'p_self'], pointIndices: [0, 1] }],
    };
    expect(analyzeParametricDof(dofDoc).entities['p_self'].constrainedDof).toBe(1);

    // 3. LINE preview with suppressStartCoincident omits start coincidence badge
    const lDoc = createBlankDocument();
    lDoc.settings.inferConstraints = true;
    lDoc.entities = [mkLine('ref', 0, 0, 50, 0), mkCircle('c_ref', 100, 100, 20)];
    const prevSup = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(50, 0)],
      basePoint: pt(50, 0),
      cursorWorld: pt(80, 30),
      snap: null,
      doc: lDoc,
      zoom: 2,
      suppressStartCoincident: true,
    });
    expect(prevSup.inferred.some((p) => p.kind === 'coincident')).toBe(false);

    // 4. CIRCLE Ctrl-click on center suppresses concentric constraint at commit
    let cst = startCommand('CIRCLE', lDoc, new Set()).nextState!;
    cst = handleCommandPoint(cst, pt(100, 100), lDoc, 2, {
      endSnap: { kind: 'center', point: pt(100, 100), label: 'Center', guides: [], entityId: 'c_ref' },
      suppressConstraints: true,
    }).nextState!;
    const afterCircle = handleCommandPoint(cst, pt(110, 100), lDoc, 2).docPatch!(lDoc);
    expect(afterCircle.constraints?.some((c) => c.kind === 'concentric')).toBe(false);

    // 5. CIRCLE step-1 preview with suppressStartCoincident hides concentric badge; ARC 3P Ctrl-start skips coincident
    const circPrevSup = inferLiveDrawingConstraints({
      commandName: 'CIRCLE',
      commandStep: 1,
      commandMode: 'CR',
      commandPoints: [pt(100, 100)],
      basePoint: pt(100, 100),
      cursorWorld: pt(120, 100),
      snap: null,
      doc: lDoc,
      zoom: 2,
      suppressStartCoincident: true,
    });
    expect(circPrevSup.inferred.some((p) => p.kind === 'concentric' || p.kind === 'coincident')).toBe(false);

    let arcSt = startCommand('ARC', lDoc, new Set()).nextState!;
    arcSt = handleCommandPoint(arcSt, pt(50, 0), lDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(50, 0), label: 'Endpoint', guides: [], entityId: 'ref', pointIndex: 1 },
      suppressConstraints: true,
    }).nextState!;
    arcSt = handleCommandPoint(arcSt, pt(75, 25), lDoc, 2).nextState!;
    const afterArc3P = handleCommandPoint(arcSt, pt(100, 0), lDoc, 2).docPatch!(lDoc);
    expect(afterArc3P.constraints?.some((c) => c.kind === 'coincident')).toBe(false);

    // 6. REVERSE on open polyline with 1-entity DCANGLE ([0, 1]) preserves exact vertices without 180° double-flip!
    const plAng: PolylineEntity = {
      ...base,
      id: 'pl_ang',
      type: 'polyline',
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50)],
      closed: false,
    };
    const plAngDoc = {
      ...createBlankDocument(),
      entities: [plAng],
      constraints: [
        {
          id: 'ang_edge',
          category: 'dimensional' as const,
          kind: 'angle' as const,
          entityIds: ['pl_ang'],
          pointIndices: [0, 1],
          targetValue: 0,
          expression: '0',
        },
      ],
    };
    const revPlAng = startCommand('REVERSE', plAngDoc, new Set(['pl_ang'])).docPatch!(plAngDoc);
    expect(revPlAng.constraints?.[0].pointIndices).toEqual([2, 1]);
    expect(revPlAng.constraints?.[0].targetValue).toBe(0);
    const solvedPlAng = solveConstraintsSafe(revPlAng);
    expect(solvedPlAng.rolledBack).toBe(false);
    const outPlAng = solvedPlAng.doc.entities[0] as PolylineEntity;
    expect(outPlAng.vertices[0]).toEqual(pt(100, 50));
    expect(outPlAng.vertices[1]).toEqual(pt(100, 0));
    expect(outPlAng.vertices[2]).toEqual(pt(0, 0));

    // 7. REVERSE remaps parameterName-only angle and 2-entity implicit-index distance cleanly
    const pAngDoc = createBlankDocument();
    pAngDoc.parameters = [{ name: 'A', expression: '30', value: 30 }];
    pAngDoc.entities = [
      mkLine('l1', 0, 0, 10 * Math.cos(30 * DEG2RAD), 10 * Math.sin(30 * DEG2RAD)),
      mkLine('l2', 0, 20, 10, 20),
    ];
    pAngDoc.constraints = [
      { id: 'c_pa', category: 'dimensional', kind: 'angle', entityIds: ['l1'], parameterName: 'A' },
      { id: 'c_d2', category: 'dimensional', kind: 'distance', entityIds: ['l1', 'l2'], targetValue: 20, expression: '20' },
    ];
    const revPa = startCommand('REVERSE', pAngDoc, new Set(['l1'])).docPatch!(pAngDoc);
    expect(revPa.constraints?.[0].expression).toBe('(A) + 180');
    expect(revPa.constraints?.[1].pointIndices).toEqual([1, 0]);
    const solvedPa = solveConstraintsSafe(revPa);
    expect(solvedPa.rolledBack).toBe(false);
    expect((solvedPa.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(0, 4);
    expect((solvedPa.doc.entities[0] as LineEntity).p2.y).toBeCloseTo(0, 4);
  });

  it('Round 5: ARC center/start Ctrl index mapping, SER endSnap preservation, REVERSE edge cases & zero-length H/V rollback', () => {
    const emptySel = new Set<string>();

    // 1. ARC CSA (+90 and -90): Ctrl on center (index 2) suppresses concentric ONLY; start coincident survives!
    const arcDoc = createBlankDocument();
    arcDoc.settings.inferConstraints = true;
    arcDoc.entities = [mkCircle('c0', 0, 0, 5), mkLine('l0', 10, 0, 30, 0)];
    for (const angleStr of ['90', '-90']) {
      let st = startCommand('ARC', arcDoc, emptySel).nextState!;
      st = handleCommandInput(st, 'CSA', arcDoc, pt(0, 0), 2).nextState!;
      // Ctrl-click center at (0,0) -> suppresses index 2 (concentric)
      st = handleCommandPoint(st, pt(0, 0), arcDoc, 2, {
        endSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'c0', pointIndex: 2 },
        suppressConstraints: true,
      }).nextState!;
      // Normal click start at (10,0) -> keeps coincident with l0!
      st = handleCommandPoint(st, pt(10, 0), arcDoc, 2, {
        endSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
      }).nextState!;
      const resDoc = handleCommandInput(st, angleStr, arcDoc, pt(0, 0), 2).docPatch!(arcDoc);
      expect(resDoc.constraints?.some((c) => c.kind === 'concentric')).toBe(false);
      expect(resDoc.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('l0'))).toBe(true);

      // Opposite: normal click center, Ctrl-click start -> keeps concentric, suppresses start coincident!
      let st2 = startCommand('ARC', arcDoc, emptySel).nextState!;
      st2 = handleCommandInput(st2, 'CSA', arcDoc, pt(0, 0), 2).nextState!;
      st2 = handleCommandPoint(st2, pt(0, 0), arcDoc, 2, {
        endSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'c0', pointIndex: 2 },
      }).nextState!;
      st2 = handleCommandPoint(st2, pt(10, 0), arcDoc, 2, {
        endSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
        suppressConstraints: true,
      }).nextState!;
      const resDoc2 = handleCommandInput(st2, angleStr, arcDoc, pt(0, 0), 2).docPatch!(arcDoc);
      expect(resDoc2.constraints?.some((c) => c.kind === 'concentric')).toBe(true);
      expect(resDoc2.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('l0'))).toBe(false);
    }

    // 2. ARC CSE: Ctrl on start keeps concentric and suppresses start coincident
    let cseSt = startCommand('ARC', arcDoc, emptySel).nextState!;
    cseSt = handleCommandInput(cseSt, 'CSE', arcDoc, pt(0, 0), 2).nextState!;
    cseSt = handleCommandPoint(cseSt, pt(0, 0), arcDoc, 2, {
      endSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'c0', pointIndex: 2 },
    }).nextState!;
    cseSt = handleCommandPoint(cseSt, pt(10, 0), arcDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
      suppressConstraints: true,
    }).nextState!;
    const afterCse = handleCommandPoint(cseSt, pt(0, 10), arcDoc, 2).docPatch!(arcDoc);
    expect(afterCse.constraints?.some((c) => c.kind === 'concentric')).toBe(true);
    expect(afterCse.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('l0'))).toBe(false);

    // 3. ARC SCE: Ctrl on center (step 1) suppresses concentric while keeping start coincident
    let sceSt = startCommand('ARC', arcDoc, emptySel).nextState!;
    sceSt = handleCommandInput(sceSt, 'SCE', arcDoc, pt(0, 0), 2).nextState!;
    sceSt = handleCommandPoint(sceSt, pt(10, 0), arcDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
    }).nextState!;
    sceSt = handleCommandPoint(sceSt, pt(0, 0), arcDoc, 2, {
      endSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'c0', pointIndex: 2 },
      suppressConstraints: true,
    }).nextState!;
    const afterSce = handleCommandPoint(sceSt, pt(0, 10), arcDoc, 2).docPatch!(arcDoc);
    expect(afterSce.constraints?.some((c) => c.kind === 'concentric')).toBe(false);
    expect(afterSce.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('l0'))).toBe(true);

    // 4. ARC SER with >400 entities: 3rd click (radius pick) does NOT clobber step-1 endSnap!
    const bigSerDoc = createBlankDocument();
    bigSerDoc.settings.inferConstraints = true;
    bigSerDoc.entities = [mkLine('end_ref', 20, 0, 40, 0)];
    for (let i = 0; i < 420; i++) {
      bigSerDoc.entities.push(mkLine(`fill_${i}`, 1000 + i * 2, 1000, 1000 + i * 2, 1005));
    }
    let serSt = startCommand('ARC', bigSerDoc, emptySel).nextState!;
    serSt = handleCommandInput(serSt, 'SER', bigSerDoc, pt(0, 0), 2).nextState!;
    serSt = handleCommandPoint(serSt, pt(0, 0), bigSerDoc, 2).nextState!;
    serSt = handleCommandPoint(serSt, pt(20, 0), bigSerDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(20, 0), label: 'Endpoint', guides: [], entityId: 'end_ref', pointIndex: 0 },
    }).nextState!;
    const afterSer = handleCommandPoint(serSt, pt(0, 15), bigSerDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(0, 15), label: 'Endpoint', guides: [], entityId: 'fill_0', pointIndex: 0 },
    }).docPatch!(bigSerDoc);
    expect(afterSer.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('end_ref'))).toBe(true);

    // 5. REVERSE on line with explicit angle pointIndices [0, 1] + missing parameterName fallback
    const revLineDoc = createBlankDocument();
    revLineDoc.entities = [
      mkLine('lh', 0, 0, 10, 0),
      mkLine('lm', 0, 5, 10 * Math.cos(30 * DEG2RAD), 5 + 10 * Math.sin(30 * DEG2RAD)),
    ];
    revLineDoc.constraints = [
      { id: 'c_lh', category: 'dimensional', kind: 'angle', entityIds: ['lh'], pointIndices: [0, 1], targetValue: 0 },
      { id: 'c_lm', category: 'dimensional', kind: 'angle', entityIds: ['lm'], parameterName: 'MISSING', targetValue: 30 },
    ];
    const afterRevLines = startCommand('REVERSE', revLineDoc, new Set(['lh', 'lm'])).docPatch!(revLineDoc);
    expect(afterRevLines.constraints?.[0].pointIndices).toEqual([0, 1]);
    expect(afterRevLines.constraints?.[0].targetValue).toBe(180);
    expect(afterRevLines.constraints?.[1].expression).toBeUndefined();
    expect(afterRevLines.constraints?.[1].targetValue).toBe(-150);
    const solvedRevLines = solveConstraintsSafe(afterRevLines);
    expect(solvedRevLines.rolledBack).toBe(false);

    // 6. REVERSE on 2-entity horizontal alignment (line + point, polyline + point)
    const alignDoc = createBlankDocument();
    alignDoc.entities = [
      mkLine('sloped', 0, 10, 20, 30),
      { ...base, id: 'pt1', type: 'point', position: pt(50, 10) },
      { ...base, id: 'poly3', type: 'polyline', vertices: [pt(0, 40), pt(10, 60), pt(20, 70)], closed: false },
      { ...base, id: 'pt2', type: 'point', position: pt(50, 40) },
    ];
    alignDoc.constraints = [
      { id: 'h_lp', category: 'geometric', kind: 'horizontal', entityIds: ['sloped', 'pt1'] },
      { id: 'h_pp', category: 'geometric', kind: 'horizontal', entityIds: ['poly3', 'pt2'] },
    ];
    const revAlign = startCommand('REVERSE', alignDoc, new Set(['sloped', 'poly3'])).docPatch!(alignDoc);
    expect(revAlign.constraints?.[0].pointIndices).toEqual([1, 0]);
    expect(revAlign.constraints?.[1].pointIndices).toEqual([2, 0]);
    const solvedAlign = solveConstraintsSafe(revAlign);
    expect(solvedAlign.rolledBack).toBe(false);
    expect((solvedAlign.doc.entities[1] as { position: { y: number } }).position.y).toBeCloseTo(10, 5);
    expect((solvedAlign.doc.entities[3] as { position: { y: number } }).position.y).toBeCloseTo(40, 5);

    // 7. Round 6: Pre-existing zero-length H line does NOT poison unrelated H line solves
    const legacyDoc = createBlankDocument();
    legacyDoc.entities = [mkLine('zh', 0, 0, 0, 0), mkLine('ok', 20, 0, 30, 4)];
    legacyDoc.constraints = [
      { id: 'c_zh', category: 'geometric', kind: 'horizontal', entityIds: ['zh'] },
      { id: 'c_ok', category: 'geometric', kind: 'horizontal', entityIds: ['ok'] },
    ];
    const solvedLegacy = solveConstraintsSafe(legacyDoc);
    expect(solvedLegacy.rolledBack).toBe(false);
    const okLine = solvedLegacy.doc.entities[1] as LineEntity;
    expect(Math.abs(okLine.p2.y - okLine.p1.y)).toBeLessThan(1e-4);

    // 8. Round 6: Pre-solve collapse guard blocks constrained STRETCH collapse (even coincident-only!) & allows unconstrained
    const stretchBase = createBlankDocument();
    stretchBase.entities = [
      mkLine('c_line', 0, 0, 10, 0),
      { ...base, id: 'anchor', type: 'point', position: pt(0, 0) },
      mkLine('free_line', 0, 20, 10, 20),
    ];
    stretchBase.constraints = [
      { id: 'c_co', category: 'geometric', kind: 'coincident', entityIds: ['c_line', 'anchor'], pointIndices: [0, 0] },
    ];
    const collapsedConstrainedDoc = {
      ...stretchBase,
      entities: [mkLine('c_line', 0, 0, 0, 0), stretchBase.entities[1], stretchBase.entities[2]],
    };
    const collapsedFreeDoc = {
      ...stretchBase,
      entities: [stretchBase.entities[0], stretchBase.entities[1], mkLine('free_line', 0, 20, 0, 20)],
    };
    expect(hasCollapsedConstrainedEntity(stretchBase, collapsedConstrainedDoc, true)).toBe(true);
    expect(hasCollapsedConstrainedEntity(stretchBase, collapsedFreeDoc, true)).toBe(false);

    // 9. Round 6: ARC CSE/SER final-click Ctrl preserves earlier constraints; SER step-2 preview shows no bogus Coincident
    let cseFinalCtrl = startCommand('ARC', arcDoc, emptySel).nextState!;
    cseFinalCtrl = handleCommandInput(cseFinalCtrl, 'CSE', arcDoc, pt(0, 0), 2).nextState!;
    cseFinalCtrl = handleCommandPoint(cseFinalCtrl, pt(0, 0), arcDoc, 2, {
      endSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'c0', pointIndex: 2 },
    }).nextState!;
    cseFinalCtrl = handleCommandPoint(cseFinalCtrl, pt(10, 0), arcDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
    }).nextState!;
    const afterCseFinalCtrl = handleCommandPoint(cseFinalCtrl, pt(0, 10), arcDoc, 2, {
      suppressConstraints: true,
    }).docPatch!(arcDoc);
    expect(afterCseFinalCtrl.constraints?.some((c) => c.kind === 'concentric')).toBe(true);
    expect(afterCseFinalCtrl.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('l0'))).toBe(true);

    const serPreviewStep2 = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'SER',
      commandPoints: [pt(0, 0), pt(20, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0),
      snap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'l0', pointIndex: 0 },
      doc: arcDoc,
      zoom: 2,
    });
    expect(serPreviewStep2.inferred.length).toBe(0);

    // 10. Round 6: ARC CONT CW past >400 entities remaps snapped endpoint across CW->CCW normalization
    const contDoc = createBlankDocument();
    contDoc.settings.inferConstraints = true;
    contDoc.entities = [mkLine('target_end', 10, -10, 25, -10)];
    for (let i = 0; i < 420; i++) {
      contDoc.entities.push(mkLine(`f_${i}`, 2000 + i * 2, 2000, 2000 + i * 2, 2005));
    }
    contDoc.entities.push(mkLine('prev_line', -10, 0, 0, 0));
    let contSt = startCommand('ARC', contDoc, emptySel).nextState!;
    contSt = handleCommandInput(contSt, 'CONT', contDoc, pt(0, 0), 2).nextState!;
    const afterCont = handleCommandPoint(contSt, pt(10, -10), contDoc, 2, {
      endSnap: { kind: 'endpoint', point: pt(10, -10), label: 'Endpoint', guides: [], entityId: 'target_end', pointIndex: 0 },
    }).docPatch!(contDoc);
    expect(afterCont.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('target_end'))).toBe(true);

    // 11. Round 6: REVERSE on polyline with GCSMOOTH at interior vertex preserves connected line direction
    const smoothDoc = createBlankDocument();
    smoothDoc.entities = [
      { ...base, id: 'pl_sm', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: false },
      mkLine('ln_sm', 10, 0, 10, -10),
    ];
    smoothDoc.constraints = [
      { id: 'c_sm', category: 'geometric', kind: 'smooth', entityIds: ['pl_sm', 'ln_sm'], pointIndices: [1, 0] },
    ];
    const revSmooth = startCommand('REVERSE', smoothDoc, new Set(['pl_sm'])).docPatch!(smoothDoc);
    const solvedSmooth = solveConstraintsSafe(revSmooth);
    expect(solvedSmooth.rolledBack).toBe(false);
    const outLnSm = solvedSmooth.doc.entities[1] as LineEntity;
    expect(outLnSm.p2.x).toBeCloseTo(10, 4);
    expect(outLnSm.p2.y).toBeCloseTo(-10, 4);

    // 12. Round 7: Solver-induced collapse (MOVE B onto fixed A) sets rolledBack + collapsedDuringSolve for both tiny (0.00008) & normal (10) lines
    for (const segLen of [0.00008, 10]) {
      const mvDoc = createBlankDocument();
      mvDoc.entities = [
        { ...base, id: 'pA', type: 'point', position: pt(0, 0) },
        { ...base, id: 'pB', type: 'point', position: pt(0, 0) }, // moved onto A!
        mkLine('ln_ab', 0, 0, segLen, 0),
      ];
      mvDoc.constraints = [
        { id: 'fA', category: 'geometric', kind: 'fix', entityIds: ['pA'] },
        { id: 'c1', category: 'geometric', kind: 'coincident', entityIds: ['ln_ab', 'pA'], pointIndices: [0, 0] },
        { id: 'c2', category: 'geometric', kind: 'coincident', entityIds: ['ln_ab', 'pB'], pointIndices: [1, 0] },
      ];
      const solvedMv = solveConstraintsSafe(mvDoc, { priorityEntityIds: new Set(['pB']) });
      expect(solvedMv.rolledBack).toBe(true);
      expect(solvedMv.collapsedDuringSolve).toBe(true);
    }

    // 13. Round 7: REVERSE on polyline that already has a zero-length edge is NOT flagged as a new collapse
    const preZeroDoc = createBlankDocument();
    preZeroDoc.entities = [
      { ...base, id: 'pz', type: 'polyline', vertices: [pt(0, 0), pt(0, 0), pt(10, 0), pt(10, 10)], closed: false },
      { ...base, id: 'pa', type: 'point', position: pt(10, 0) },
    ];
    preZeroDoc.constraints = [
      { id: 'cpz', category: 'geometric', kind: 'coincident', entityIds: ['pz', 'pa'], pointIndices: [2, 0] },
    ];
    const revPreZero = startCommand('REVERSE', preZeroDoc, new Set(['pz'])).docPatch!(preZeroDoc);
    expect(hasCollapsedConstrainedEntity(preZeroDoc, revPreZero, true)).toBe(false);

    // 14. Round 7: ARC CSE/SCE step-2 preview omits Coincident when snapped endpoint is off the fixed radius
    const csePreviewDoc = createBlankDocument();
    csePreviewDoc.settings.inferConstraints = true;
    csePreviewDoc.entities = [mkLine('l_top', 0, 10, 10, 10), mkLine('l_far', 0, 20, 10, 20)];
    const cseOffRadius = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 20),
      snap: { kind: 'endpoint', point: pt(0, 20), label: 'Endpoint', guides: [], entityId: 'l_far', pointIndex: 0 },
      doc: { ...csePreviewDoc, entities: [mkLine('l_far', 0, 20, 10, 20)] },
      zoom: 2,
    });
    expect(cseOffRadius.inferred.length).toBe(0);
    const cseOnRadius = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10),
      snap: { kind: 'endpoint', point: pt(0, 10), label: 'Endpoint', guides: [], entityId: 'l_top', pointIndex: 0 },
      doc: csePreviewDoc,
      zoom: 2,
    });
    expect(cseOnRadius.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'l_top')).toBe(true);

    // 15. Round 7: GCSMOOTH 90°/90° tie-break on collinear interior polyline vertex is invariant under REVERSE
    const tieDoc = createBlankDocument();
    tieDoc.entities = [
      { ...base, id: 'pl_tie', type: 'polyline', vertices: [pt(-10, 0), pt(0, 0), pt(10, 0)], closed: false },
      mkLine('ln_tie', 0, 0, 0, 10),
    ];
    tieDoc.constraints = [
      { id: 'c_tie', category: 'geometric', kind: 'smooth', entityIds: ['pl_tie', 'ln_tie'], pointIndices: [1, 0] },
    ];
    const solvedTieFwd = solveConstraintsSafe(tieDoc);
    const revTie = startCommand('REVERSE', tieDoc, new Set(['pl_tie'])).docPatch!(tieDoc);
    const solvedTieRev = solveConstraintsSafe(revTie);
    expect(solvedTieFwd.rolledBack).toBe(false);
    expect(solvedTieRev.rolledBack).toBe(false);
    expect((solvedTieRev.doc.entities[1] as LineEntity).p2.x).toBeCloseTo(
      (solvedTieFwd.doc.entities[1] as LineEntity).p2.x,
      4,
    );
    expect((solvedTieRev.doc.entities[1] as LineEntity).p2.y).toBeCloseTo(
      (solvedTieFwd.doc.entities[1] as LineEntity).p2.y,
      4,
    );

    // 16. Round 8: Solver-induced collapse sets collapsedDuringSolve EVEN when parallel/perpendicular returns Infinity!
    const parCollapseDoc = createBlankDocument();
    parCollapseDoc.entities = [
      { ...base, id: 'pA', type: 'point', position: pt(0, 0) },
      { ...base, id: 'pB', type: 'point', position: pt(0, 0) }, // moved onto A
      mkLine('ln_ab', 0, 0, 10, 0),
      mkLine('ref_h', 0, 5, 10, 5),
    ];
    parCollapseDoc.constraints = [
      { id: 'fA', category: 'geometric', kind: 'fix', entityIds: ['pA'] },
      { id: 'fRef', category: 'geometric', kind: 'fix', entityIds: ['ref_h'] },
      { id: 'c1', category: 'geometric', kind: 'coincident', entityIds: ['ln_ab', 'pA'], pointIndices: [0, 0] },
      { id: 'c2', category: 'geometric', kind: 'coincident', entityIds: ['ln_ab', 'pB'], pointIndices: [1, 0] },
      { id: 'par', category: 'geometric', kind: 'parallel', entityIds: ['ref_h', 'ln_ab'] },
    ];
    const solvedParCollapse = solveConstraintsSafe(parCollapseDoc, { priorityEntityIds: new Set(['pB']) });
    expect(solvedParCollapse.rolledBack).toBe(true);
    expect(solvedParCollapse.collapsedDuringSolve).toBe(true);

    // 17. Round 8: Grip opening an existing zero-length polyline edge while collapsing neighbor IS detected as collapse
    const swapZeroBase = createBlankDocument();
    swapZeroBase.entities = [
      { ...base, id: 'pzs', type: 'polyline', vertices: [pt(-10, 0), pt(0, 0), pt(0, 0), pt(0, 10)], closed: false },
      { ...base, id: 'pt_end', type: 'point', position: pt(0, 10) },
    ];
    swapZeroBase.constraints = [
      { id: 'c_pzs', category: 'geometric', kind: 'coincident', entityIds: ['pzs', 'pt_end'], pointIndices: [3, 0] },
    ];
    const swapZeroAfter = {
      ...swapZeroBase,
      entities: [
        { ...base, id: 'pzs', type: 'polyline' as const, vertices: [pt(-10, 0), pt(-10, 0), pt(0, 0), pt(0, 10)], closed: false },
        swapZeroBase.entities[1],
      ],
    };
    expect(hasCollapsedConstrainedEntity(swapZeroBase, swapZeroAfter, true)).toBe(true);

    // 18. Round 8: ARC CSE/SCE step-2 off-radius click at (0,20) previews Coincident at projected actualEnd (0,10) when an endpoint sits there!
    const projArcDoc = createBlankDocument();
    projArcDoc.settings.inferConstraints = true;
    projArcDoc.entities = [mkLine('at10', 0, 10, 5, 10), mkLine('at20', 0, 20, 5, 20)];
    for (const mode of ['CSE', 'SCE'] as const) {
      const cmdPts = mode === 'CSE' ? [pt(0, 0), pt(10, 0)] : [pt(10, 0), pt(0, 0)];
      const projPrev = inferLiveDrawingConstraints({
        commandName: 'ARC',
        commandStep: 2,
        commandMode: mode,
        commandPoints: cmdPts,
        basePoint: pt(0, 0),
        cursorWorld: pt(0, 20),
        snap: { kind: 'endpoint', point: pt(0, 20), label: 'Endpoint', guides: [], entityId: 'at20', pointIndex: 0 },
        doc: projArcDoc,
        zoom: 2,
      });
      const co = projPrev.inferred.find((p) => p.kind === 'coincident');
      expect(co?.targetEntityId).toBe('at10');
      expect(co?.anchorWorld.x).toBeCloseTo(0, 4);
      expect(co?.anchorWorld.y).toBeCloseTo(10, 4);
    }

    // 19. Round 9: AutoLISP entmod collapse is rejected before undoStack / SAVE snapshot!
    const lispDoc = createBlankDocument();
    lispDoc.entities = [mkLine('l_lisp', 0, 0, 10, 0)];
    lispDoc.constraints = [{ id: 'c_hl', category: 'geometric', kind: 'horizontal', entityIds: ['l_lisp'] }];
    const lispRes = runAutoLisp(
      `(progn
         (command "UNDO" "A" "OFF")
         (setq e (entget (entlast)))
         (entmod (subst '(11 0.0 0.0 0.0) (assoc 11 e) e))
         (command "SAVE")
         (entmod (subst '(11 20.0 0.0 0.0) (assoc 11 (entget (entlast))) (entget (entlast)))))`,
      lispDoc,
      undefined,
      { undoStack: [], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(lispRes.error).toBeUndefined();
    expect(lispRes.output.some((l) => l.includes('Edit rejected'))).toBe(true);
    // SAVE snapshot captured valid (10,0), NOT collapsed (0,0)!
    const saveAction = lispRes.requestedHostActions?.find((a) => a.action === 'save');
    expect(saveAction).toBeDefined();
    expect((saveAction!.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(10, 4);
    // Final doc is (20,0) and undoStack has NO collapsed zero-length snapshot!
    expect((lispRes.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(20, 4);
    for (const snap of lispRes.undoStack ?? []) {
      const sl = snap.entities[0] as LineEntity;
      expect(Math.hypot(sl.p2.x - sl.p1.x, sl.p2.y - sl.p1.y)).toBeGreaterThan(1);
    }

    // 20. Round 9: ARC CSE/SCE step-2 Center snap previews Coincident matching commit
    const arcCenterDoc = createBlankDocument();
    arcCenterDoc.settings.inferConstraints = true;
    arcCenterDoc.entities = [mkCircle('c_end', 0, 10, 3)];
    for (const mode of ['CSE', 'SCE'] as const) {
      const cmdPts = mode === 'CSE' ? [pt(0, 0), pt(10, 0)] : [pt(10, 0), pt(0, 0)];
      const prevCenter = inferLiveDrawingConstraints({
        commandName: 'ARC',
        commandStep: 2,
        commandMode: mode,
        commandPoints: cmdPts,
        basePoint: pt(0, 0),
        cursorWorld: pt(0, 10),
        snap: { kind: 'center', point: pt(0, 10), label: 'Center', guides: [], entityId: 'c_end', pointIndex: 2 },
        doc: arcCenterDoc,
        zoom: 2,
      });
      expect(prevCenter.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'c_end')).toBe(true);
    }

    // 21. Round 9: REVERSE + tiny solver nudge on pre-existing zero-length polyline compares nextDoc -> solved.doc (no false rejection)
    const asymZeroDoc = createBlankDocument();
    asymZeroDoc.entities = [
      { ...base, id: 'paz', type: 'polyline', vertices: [pt(0, 0), pt(0, 0), pt(10, 0), pt(10.0005, 10)], closed: false },
    ];
    asymZeroDoc.constraints = [
      { id: 'c_v', category: 'geometric', kind: 'vertical', entityIds: ['paz'], pointIndices: [2, 3] },
    ];
    const revAsym = startCommand('REVERSE', asymZeroDoc, new Set(['paz'])).docPatch!(asymZeroDoc);
    expect(hasCollapsedConstrainedEntity(asymZeroDoc, revAsym, true)).toBe(false);
    const solvedAsym = solveConstraintsSafe(revAsym);
    expect(solvedAsym.rolledBack).toBe(false);
    expect(hasCollapsedConstrainedEntity(asymZeroDoc, solvedAsym.doc, true)).toBe(true);
    expect(hasCollapsedConstrainedEntity(revAsym, solvedAsym.doc, true)).toBe(false);

    // 22. Round 10: .scr runner rejects collapsed STRETCH without pushing a no-op undo entry!
    const scrDoc = createBlankDocument();
    scrDoc.entities = [mkLine('l_scr', 0, 0, 10, 0)];
    scrDoc.constraints = [{ id: 'c_hs', category: 'geometric', kind: 'horizontal', entityIds: ['l_scr'] }];
    const scrRes = runCadScript(
      ['UNDO', 'A', 'OFF', 'POINT', '50,50', 'STRETCH', '9,-1', '11,1', '10,0', '0,0', 'UNDO', '1', 'SAVE'].join('\n'),
      scrDoc,
      { undoStack: [], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(scrRes.error).toBeUndefined();
    expect(scrRes.logs.some((l) => l.includes('Edit rejected'))).toBe(true);
    const scrSave = scrRes.requestedHostActions?.find((a) => a.action === 'save');
    expect(scrSave).toBeDefined();
    // UNDO 1 undid POINT 50,50 cleanly (not a bogus STRETCH no-op entry!)
    expect(scrSave!.doc.entities.length).toBe(1);
    expect((scrSave!.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(10, 4);

    // 23. Round 10: ARC CSE/SCE ignores non-constrainable DONUT center snap; LINE accepts Circle center snap
    const donutDoc = createBlankDocument();
    donutDoc.settings.inferConstraints = true;
    donutDoc.entities = [
      {
        ...base,
        id: 'dn1',
        type: 'polyline',
        vertices: [
          { x: -2, y: 10, bulge: 1 },
          { x: 2, y: 10, bulge: 1 },
        ],
        closed: true,
      },
      mkCircle('circ1', 20, 20, 5),
    ];
    for (const mode of ['CSE', 'SCE'] as const) {
      const cmdPts = mode === 'CSE' ? [pt(0, 0), pt(10, 0)] : [pt(10, 0), pt(0, 0)];
      const prevDonut = inferLiveDrawingConstraints({
        commandName: 'ARC',
        commandStep: 2,
        commandMode: mode,
        commandPoints: cmdPts,
        basePoint: pt(0, 0),
        cursorWorld: pt(0, 10),
        snap: { kind: 'center', point: pt(0, 10), label: 'Center', guides: [], entityId: 'dn1' },
        doc: donutDoc,
        zoom: 2,
      });
      expect(prevDonut.inferred.some((p) => p.kind === 'coincident')).toBe(false);
    }
    const lineCenterPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(20, 20),
      snap: { kind: 'center', point: pt(20, 20), label: 'Center', guides: [], entityId: 'circ1', pointIndex: 2 },
      doc: donutDoc,
      zoom: 2,
    });
    expect(lineCenterPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'circ1')).toBe(true);

    // 24. Round 11: 9-point reverse-ordered coincident chain converges via unprioritized fallback in .scr MOVE + SAVE!
    const chainDoc = createBlankDocument();
    chainDoc.entities = [mkLine('ch_ln', -100, 0, 0, 0)];
    for (let i = 0; i < 9; i++) {
      chainDoc.entities.push({ ...base, id: `P${i}`, type: 'point', position: pt(0, 0) });
    }
    chainDoc.constraints = [];
    for (let i = 7; i >= 0; i--) {
      chainDoc.constraints.push({
        id: `ch_${i}`,
        category: 'geometric',
        kind: 'coincident',
        entityIds: [`P${i}`, `P${i + 1}`],
        pointIndices: [0, 0],
      });
    }
    chainDoc.constraints.push({
      id: 'ch_ln_p0',
      category: 'geometric',
      kind: 'coincident',
      entityIds: ['ch_ln', 'P0'],
      pointIndices: [1, 0],
    });
    const chainScr = runCadScript(['MOVE', '-50,0', '', '0,0', '10,5', 'SAVE'].join('\n'), chainDoc);
    expect(chainScr.error).toBeUndefined();
    const chainSaved = chainScr.requestedHostActions?.find((a) => a.action === 'save')?.doc;
    expect(chainSaved).toBeDefined();
    const savedLn = chainSaved!.entities[0] as LineEntity;
    // Extended prioritized retry preserves user's drag intent (~8.3, ~4.15) rather than pulling back to (2,1)!
    expect(savedLn.p2.x).toBeGreaterThan(7.5);
    expect(savedLn.p2.y).toBeGreaterThan(3.5);
    for (let i = 0; i < 9; i++) {
      const pEnt = chainSaved!.entities[i + 1] as { position: { x: number; y: number } };
      expect(dist(savedLn.p2, pEnt.position)).toBeLessThan(1e-4);
    }
    // Shared solver guarantees grip preview and commit land on the EXACT same coordinates!
    const movedChainDoc = {
      ...chainDoc,
      entities: [mkLine('ch_ln', -90, 5, 10, 5), ...chainDoc.entities.slice(1)],
    };
    const prevChain = solveWithPriorityFallback(movedChainDoc, 160, 1e-6, {
      priorityEntityIds: new Set(['ch_ln']),
      skipAssociativeSync: true,
    });
    const commitChain = solveConstraintsSafe(movedChainDoc, { priorityEntityIds: new Set(['ch_ln']) });
    expect(prevChain.result.converged).toBe(true);
    expect(commitChain.rolledBack).toBe(false);
    expect(dist((prevChain.result.doc.entities[0] as LineEntity).p2, (commitChain.doc.entities[0] as LineEntity).p2)).toBeLessThan(1e-6);

    // 25. Round 11: PLINE intermediate Circle center snap matches preview -> commit (both Enter and Close)
    for (const closeCmd of ['', 'C'] as const) {
      let plSt = startCommand('PLINE', donutDoc, emptySel).nextState!;
      plSt = handleCommandPoint(plSt, pt(0, 0), donutDoc, 2).nextState!;
      const plCenterSnap = { kind: 'center' as const, point: pt(20, 20), label: 'Center', guides: [], entityId: 'circ1', pointIndex: 2 };
      const plPrev = inferLiveDrawingConstraints({
        commandName: 'PLINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        polyVerts: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(20, 20),
        snap: plCenterSnap,
        doc: donutDoc,
        zoom: 2,
      });
      expect(plPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'circ1')).toBe(true);
      plSt = handleCommandPoint(plSt, pt(20, 20), donutDoc, 2, {
        endSnap: plCenterSnap,
        inferredPreviews: plPrev.inferred,
      }).nextState!;
      plSt = handleCommandPoint(plSt, pt(40, 0), donutDoc, 2).nextState!;
      const afterPl = handleCommandInput(plSt, closeCmd, donutDoc, pt(40, 0), 2).docPatch!(donutDoc);
      expect(
        afterPl.constraints?.some(
          (c) =>
            c.kind === 'coincident' &&
            c.entityIds.includes('circ1') &&
            c.pointIndices?.[0] === 2 &&
            c.pointIndices?.[1] === 1,
        ),
      ).toBe(true);
    }

    // 26. Round 11: LINE & CIRCLE step-1 start badges use exact commit tol (1e-3) + startSnap (incl. circle center)
    const startTolDoc = createBlankDocument();
    startTolDoc.settings.inferConstraints = true;
    startTolDoc.entities = [
      { ...base, id: 'pt_o', type: 'point', position: pt(0, 0) },
      mkCircle('c_o', 0, 0, 5),
      mkCircle('c_20', 20, 20, 5),
    ];
    const lineOffStart = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0.1, 0)],
      basePoint: pt(0.1, 0),
      cursorWorld: pt(10, 8),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(lineOffStart.inferred.some((p) => p.kind === 'coincident')).toBe(false);
    const circOffStart = inferLiveDrawingConstraints({
      commandName: 'CIRCLE',
      commandStep: 1,
      commandMode: 'CR',
      commandPoints: [pt(0.1, 0)],
      basePoint: pt(0.1, 0),
      cursorWorld: pt(10, 0),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(circOffStart.inferred.some((p) => p.kind === 'concentric' || p.kind === 'coincident')).toBe(false);
    const lineCenterStartPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(20, 20)],
      basePoint: pt(20, 20),
      cursorWorld: pt(35, 28),
      snap: null,
      startSnap: { kind: 'center', point: pt(20, 20), label: 'Center', guides: [], entityId: 'c_20', pointIndex: 2 },
      doc: startTolDoc,
      zoom: 2,
    });
    expect(lineCenterStartPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'c_20')).toBe(true);

    // 27. Round 12: LINE -> Undo preserves Ctrl suppression on start point!
    let lnUndoSt = startCommand('LINE', startTolDoc, emptySel).nextState!;
    lnUndoSt = handleCommandPoint(lnUndoSt, pt(0, 0), startTolDoc, 2, {
      endSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pt_o', pointIndex: 0 },
      suppressConstraints: true,
    }).nextState!;
    const seg1Act = handleCommandPoint(lnUndoSt, pt(30, 10), startTolDoc, 2);
    lnUndoSt = seg1Act.nextState!;
    const undoneSt = handleCommandInput(lnUndoSt, 'U', startTolDoc, pt(30, 10), 2).nextState!;
    expect(undoneSt.suppressedVertices).toContain(0);
    const seg2Doc = handleCommandPoint(undoneSt, pt(40, 15), startTolDoc, 2).docPatch!(startTolDoc);
    expect(seg2Doc.constraints?.some((c) => c.kind === 'coincident' && c.entityIds.includes('pt_o'))).toBe(false);

    // 28. Round 12: CIRCLE step 0 prioritizes Concentric over Coincident when a POINT sits on a circle center (matching step 1 & commit!)
    const circStep0 = inferLiveDrawingConstraints({
      commandName: 'CIRCLE',
      commandStep: 0,
      commandMode: 'CR',
      commandPoints: [],
      basePoint: null,
      cursorWorld: pt(0, 0),
      snap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pt_o', pointIndex: 0 },
      doc: startTolDoc,
      zoom: 2,
    });
    expect(circStep0.inferred.some((p) => p.kind === 'concentric' && p.targetEntityId === 'c_o')).toBe(true);
    expect(circStep0.inferred.some((p) => p.kind === 'coincident')).toBe(false);

    // 29. Round 12: OSNAP-off proximity preview matches commit for LINE, PLINE (line & arc modes)
    const osnapOffDoc = createBlankDocument();
    osnapOffDoc.settings.inferConstraints = true;
    osnapOffDoc.entities = [{ ...base, id: 'pt_end', type: 'point', position: pt(100, 8) }];
    const lineProxPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(100, 8),
      snap: null,
      doc: osnapOffDoc,
      zoom: 2,
    });
    expect(lineProxPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'pt_end')).toBe(true);
    const plArcProxPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 1,
      commandMode: 'arc',
      commandPoints: [pt(0, 0)],
      polyVerts: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(100, 8),
      snap: null,
      doc: osnapOffDoc,
      zoom: 2,
    });
    expect(plArcProxPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'pt_end')).toBe(true);

    // 30. Round 13: Unrelated broken component (fix + unsatisfied distance) does NOT block priority-scoped solve!
    const isoDoc = createBlankDocument();
    isoDoc.entities = [mkLine('line_a', 0, 0, 10, 4), mkLine('line_b', 0, 50, 10, 50)];
    isoDoc.constraints = [
      { id: 'c_ha', category: 'geometric', kind: 'horizontal', entityIds: ['line_a'] },
      { id: 'c_fb', category: 'geometric', kind: 'fix', entityIds: ['line_b'] },
      { id: 'c_db', category: 'dimensional', kind: 'distance', entityIds: ['line_b'], targetValue: 20, expression: '20' },
    ];
    const solvedIso = solveConstraintsSafe(isoDoc, { priorityEntityIds: new Set(['line_a']) });
    expect(solvedIso.rolledBack).toBe(false);
    expect((solvedIso.doc.entities[0] as LineEntity).p2.y).toBeCloseTo((solvedIso.doc.entities[0] as LineEntity).p1.y, 4);

    // 31. Round 13 & Round 17: Valid LINE segment near two closely spaced FIX points drops collapsing 2nd coincidence instead of disappearing,
    // and `U` undoes only that segment (never undoing earlier POINT 50,50)!
    const rejLineDoc = createBlankDocument();
    rejLineDoc.settings.inferConstraints = true;
    rejLineDoc.entities = [
      { ...base, id: 'fp1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'fp2', type: 'point', position: pt(1e-7, 0) },
    ];
    rejLineDoc.constraints = [
      { id: 'ff1', category: 'geometric', kind: 'fix', entityIds: ['fp1'] },
      { id: 'ff2', category: 'geometric', kind: 'fix', entityIds: ['fp2'] },
    ];
    const rejLineRes = runCadScript(
      ['UNDO', 'A', 'OFF', 'POINT', '50,50', 'LINE', '-0.0005,0', '0.0005,0', 'U', ''].join('\n'),
      rejLineDoc,
      { undoStack: [], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rejLineRes.error).toBeUndefined();
    expect(rejLineRes.doc.entities.some((e) => e.type === 'point' && Math.hypot(e.position.x - 50, e.position.y - 50) < 1e-3)).toBe(true);
    expect(rejLineRes.doc.entities.filter((e) => e.type === 'line').length).toBe(0);

    // 32. Round 13: M2P/FROM preserve Ctrl suppressConstraints AND do not infer unpreviewed perpendicular!
    const modDoc = createBlankDocument();
    modDoc.settings.inferConstraints = true;
    modDoc.entities = [
      { ...base, id: 'p10', type: 'point', position: pt(10, 0) },
      mkLine('diag', 0, 0, 10, 10),
    ];
    let m2pCtrl = startCommand('LINE', modDoc, emptySel).nextState!;
    m2pCtrl = handleCommandPoint(m2pCtrl, pt(0, 0), modDoc, 2).nextState!;
    m2pCtrl = handleCommandInput(m2pCtrl, 'M2P', modDoc, pt(0, 0), 2).nextState!;
    m2pCtrl = handleCommandPoint(m2pCtrl, pt(8, 0), modDoc, 2).nextState!;
    const afterM2pCtrl = handleCommandPoint(m2pCtrl, pt(12, 0), modDoc, 2, { suppressConstraints: true }).docPatch!(modDoc);
    expect(afterM2pCtrl.constraints?.length ?? 0).toBe(0);

    let m2pPerp = startCommand('LINE', modDoc, emptySel).nextState!;
    m2pPerp = handleCommandPoint(m2pPerp, pt(10, 10), modDoc, 2).nextState!;
    m2pPerp = handleCommandInput(m2pPerp, 'M2P', modDoc, pt(10, 10), 2).nextState!;
    m2pPerp = handleCommandPoint(m2pPerp, pt(15, 5), modDoc, 2).nextState!;
    const afterM2pPerp = handleCommandPoint(m2pPerp, pt(25, -5), modDoc, 2).docPatch!(modDoc);
    expect(afterM2pPerp.constraints?.some((c) => c.kind === 'perpendicular')).toBe(false);

    // 33. Round 13: ARC center OSNAP-off Concentric preview, rotated RECTANG hides H/V, collinear PLINE Arc shows H!
    const arcCenterOsnapOff = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 0,
      commandMode: 'CSE',
      commandPoints: [],
      basePoint: null,
      cursorWorld: pt(0, 0),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(arcCenterOsnapOff.inferred.some((p) => p.kind === 'concentric' && p.targetEntityId === 'c_o')).toBe(true);

    const rotRectPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 0, 30],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(15, 9),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(rotRectPrev.inferred.some((p) => p.kind === 'horizontal' || p.kind === 'vertical')).toBe(false);

    const colPlArcPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'arc',
      commandPoints: [pt(0, 0), pt(5, 0)],
      polyVerts: [pt(0, 0), pt(5, 0)],
      basePoint: pt(5, 0),
      cursorWorld: pt(10, 0),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(colPlArcPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 34. Round 14: Newly drawn constrained LINE solves cleanly via scopeEntityIds even with an unrelated broken component!
    const brokenBase = createBlankDocument();
    brokenBase.settings.inferConstraints = true;
    brokenBase.entities = [
      mkLine('broken_ln', 0, 50, 10, 50),
      { ...base, id: 'scope_anchor', type: 'point', position: pt(0, 0.0005) },
    ];
    brokenBase.constraints = [
      { id: 'bf', category: 'geometric', kind: 'fix', entityIds: ['broken_ln'] },
      { id: 'bd', category: 'dimensional', kind: 'distance', entityIds: ['broken_ln'], targetValue: 20, expression: '20' },
      { id: 'sa_f', category: 'geometric', kind: 'fix', entityIds: ['scope_anchor'] },
    ];
    // Simulate a clicked near-horizontal LINE (0,0)->(10,0) near fixed anchor (0,0.0005)
    let brSt = startCommand('LINE', brokenBase, new Set()).nextState!;
    brSt = handleCommandPoint(brSt, pt(0, 0), brokenBase, 0.5).nextState!;
    const brAfter = handleCommandPoint(brSt, pt(10, 0), brokenBase, 0.5).docPatch!(brokenBase);
    const scopeCheck = computeSolveScope(brokenBase, brAfter);
    const brSolved = solveConstraintsSafe(brAfter, scopeCheck);
    expect(brSolved.rolledBack).toBe(false);
    const drawnLine = brSolved.doc.entities.find((e) => e.id !== 'broken_ln' && e.type === 'line') as LineEntity | undefined;
    expect(drawnLine).toBeDefined();
    expect(drawnLine!.p1.y).toBeCloseTo(0.0005, 6);
    expect(Math.abs(drawnLine!.p2.y - drawnLine!.p1.y)).toBeLessThan(1e-6);
    expect(scopeCheck.scopeEntityIds?.has(drawnLine!.id)).toBe(true);

    // 35. Round 14 & Round 17: AutoLISP (command "LINE" ...) + "U" keeps earlier POINT (50,50) intact!
    const lispRejRes = runAutoLisp(
      `(progn (command "UNDO" "A" "OFF") (command "POINT" '(50 50)) (command "LINE" '(-0.0005 0) '(0.0005 0) "U" ""))`,
      rejLineDoc,
      undefined,
      { undoStack: [], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(lispRejRes.error).toBeUndefined();
    expect(
      lispRejRes.doc.entities.some((e) => e.type === 'point' && Math.hypot(e.position.x - 50, e.position.y - 50) < 1e-3),
    ).toBe(true);
    expect(lispRejRes.doc.entities.filter((e) => e.type === 'line').length).toBe(0);

    // 36. Round 14: 90°-rotated RECTANG shows H/V badges & short collinear PLINE Arc (5->6) at zoom 2 shows Horizontal!
    const rect90Prev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 0, 90],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(15, 9),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(rect90Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(rect90Prev.inferred.some((p) => p.kind === 'vertical')).toBe(true);

    const shortColPlArcPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'arc',
      commandPoints: [pt(0, 0), pt(5, 0)],
      polyVerts: [pt(0, 0), pt(5, 0)],
      basePoint: pt(5, 0),
      cursorWorld: pt(6, 0),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(shortColPlArcPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 37. Round 15: Chained LINE stays connected with zero gap when solver adjusts segment 1 (both .scr & AutoLISP) + LINE C closes cleanly!
    const lineChainBase = createBlankDocument();
    lineChainBase.settings.inferConstraints = true;
    const lineChainScr = runCadScript(['LINE', '0,0', '10000,5', '@0,100', ''].join('\n'), lineChainBase);
    expect(lineChainScr.error).toBeUndefined();
    const chainLinesScr = lineChainScr.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(chainLinesScr.length).toBe(2);
    expect(dist(chainLinesScr[0].p2, chainLinesScr[1].p1)).toBeLessThan(1e-6);
    expect(Math.abs(chainLinesScr[1].p2.y - chainLinesScr[1].p1.y - 100)).toBeLessThan(1e-4);

    const lineChainLisp = runAutoLisp(`(command "LINE" '(0 0) '(10000 5) "@0,100" "C")`, lineChainBase);
    expect(lineChainLisp.error).toBeUndefined();
    const chainLinesLisp = lineChainLisp.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(chainLinesLisp.length).toBe(3);
    expect(dist(chainLinesLisp[0].p2, chainLinesLisp[1].p1)).toBeLessThan(1e-6);
    expect(dist(chainLinesLisp[1].p2, chainLinesLisp[2].p1)).toBeLessThan(1e-6);
    expect(dist(chainLinesLisp[2].p2, chainLinesLisp[0].p1)).toBeLessThan(1e-6);

    // 38. Round 15 & Round 17: Rejected chained TRIM (blocked by TRACE) with M2P/FROM clears pointModifier in .scr & AutoLISP,
    // AND M2P/FROM on LINE clears pointModifier and restores basePoint cleanly!
    const traceTrimDoc = createBlankDocument();
    traceTrimDoc.entities = [mkLine('tt_h', 0, 0, 10, 0), mkLine('tt_v', 5, -5, 5, 5)];
    traceTrimDoc.traces = [{ id: 'tr1', name: 'T1', author: 'test', createdAt: new Date().toISOString(), visible: true, entities: [] }];
    traceTrimDoc.activeTraceId = 'tr1';
    const trimM2pScr = runCadScript(['TRIM', 'M2P', '0,0', '4,0', '2,0', ''].join('\n'), traceTrimDoc);
    expect(trimM2pScr.error).toBeUndefined();
    expect(trimM2pScr.logs.filter((l) => l.includes('TRACE mode active')).length).toBe(2);

    const trimFromLisp = runAutoLisp(`(command "TRIM" "FROM" '(0 0) "@2,0" '(2 0) "")`, traceTrimDoc);
    expect(trimFromLisp.error).toBeUndefined();
    expect(trimFromLisp.doc.entities.length).toBe(2);

    const m2pScr = runCadScript(['LINE', '-0.0005,0', 'M2P', '10,0', '-9.999,0', '20,20', ''].join('\n'), rejLineDoc);
    expect(m2pScr.error).toBeUndefined();
    const m2pLinesScr = m2pScr.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(m2pLinesScr.length).toBe(2);
    expect(dist(m2pLinesScr[1].p2, pt(20, 20))).toBeLessThan(1e-4);

    const fromLisp = runAutoLisp(`(command "LINE" '(-0.0005 0) "FROM" '(10 0) "@-9.9995,0" "@20,20" "")`, rejLineDoc);
    expect(fromLisp.error).toBeUndefined();
    const fromLinesLisp = fromLisp.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(fromLinesLisp.length).toBe(2);
    expect(dist(fromLinesLisp[1].p2, pt(20.0005, 20))).toBeLessThan(1e-4);

    // 39. Round 15: Scoped solve for badge edit, direct constraint command, removed constraint, and no-op setting toggle next to brokenBase!
    const badgeDoc = {
      ...brokenBase,
      entities: [...brokenBase.entities, mkLine('ind_ln', 0, 0, 10, 0)],
      constraints: [
        ...brokenBase.constraints,
        { id: 'ind_d', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['ind_ln'], targetValue: 10, expression: '10' },
      ],
    };
    const badgeEdited = {
      ...badgeDoc,
      constraints: badgeDoc.constraints.map((c) => (c.id === 'ind_d' ? { ...c, targetValue: 15, expression: '15' } : c)),
    };
    const badgeSolved = solveConstraintsSafe(badgeEdited, { scopeEntityIds: new Set(['ind_ln']) });
    expect(badgeSolved.rolledBack).toBe(false);
    const solvedInd = badgeSolved.doc.entities.find((e): e is LineEntity => e.id === 'ind_ln')!;
    expect(Math.abs(dist(solvedInd.p1, solvedInd.p2) - 15)).toBeLessThan(1e-4);

    const gchDoc = { ...brokenBase, entities: [...brokenBase.entities, mkLine('slant_ln', 0, 0, 10, 2)] };
    const gchScr = runCadScript(['GCHORIZONTAL', '5,1', ''].join('\n'), gchDoc);
    expect(gchScr.error).toBeUndefined();
    const gchLine = gchScr.doc.entities.find((e): e is LineEntity => e.id === 'slant_ln')!;
    expect(Math.abs(gchLine.p2.y - gchLine.p1.y)).toBeLessThan(1e-4);

    const removedConDoc = { ...badgeDoc, constraints: badgeDoc.constraints.filter((c) => c.id !== 'ind_d') };
    const removedScope = computeSolveScope(badgeDoc, removedConDoc);
    expect(removedScope.scopeEntityIds?.has('ind_ln')).toBe(true);
    const layerOnlyDoc = { ...badgeDoc, settings: { ...badgeDoc.settings, gridVisible: !badgeDoc.settings.gridVisible } };
    const layerOnlyScope = computeSolveScope(badgeDoc, layerOnlyDoc);
    expect(layerOnlyScope.fullSolve).toBeUndefined();
    expect(layerOnlyScope.scopeEntityIds).toBeUndefined();

    // 40. Round 15: Rejected completed LISP MOVE clears ctx.selection so a subsequent ERASE does NOT erase the entity!
    const lispSelDoc = createBlankDocument();
    lispSelDoc.entities = [
      { ...base, id: 'ls_p1', type: 'point', position: pt(0, 0) },
      mkLine('ls_ln', 0, 0, 10, 0),
    ];
    lispSelDoc.constraints = [
      { id: 'ls_fix', category: 'geometric', kind: 'fix', entityIds: ['ls_p1'] },
      { id: 'ls_c1', category: 'geometric', kind: 'coincident', entityIds: ['ls_p1', 'ls_ln'], pointIndices: [0, 0] },
    ];
    const lispSelRes = runAutoLisp(
      `(progn (command "MOVE" (entlast) "" '(0 0) '(-10 0)) (command "ERASE"))`,
      lispSelDoc,
    );
    expect(lispSelRes.error).toBeUndefined();
    expect(lispSelRes.doc.entities.some((e) => e.id === 'ls_ln')).toBe(true);

    // 41. Round 15: Narrow RECTANG (10x0.5) & short LINE (0.5) at zoom 2 show H/V preview badges matching commit!
    const narrowRectPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 0, 0],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.5),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(narrowRectPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(narrowRectPrev.inferred.some((p) => p.kind === 'vertical')).toBe(true);

    const shortLinePrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0.5, 0),
      snap: null,
      doc: startTolDoc,
      zoom: 2,
    });
    expect(shortLinePrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 42. Round 15: 129-constraint chain component preview solve (160 iter cap) matches commit solve 1:1!
    const bigChain = createBlankDocument();
    bigChain.entities = [
      mkLine('bc_ln', -10, 0, 0, 0),
      ...Array.from({ length: 5 }, (_, i) => ({ ...base, id: `bc_p${i}`, type: 'point' as const, position: pt(0, 0) })),
      ...Array.from({ length: 123 }, (_, i) => mkLine(`bc_sp${i}`, 0, 0, 20, i + 1)),
    ];
    bigChain.constraints = [
      { id: 'bc_c0', category: 'geometric', kind: 'coincident', entityIds: ['bc_ln', 'bc_p0'], pointIndices: [1, 0] },
      { id: 'bc_c4', category: 'geometric', kind: 'coincident', entityIds: ['bc_p3', 'bc_p4'], pointIndices: [0, 0] },
      { id: 'bc_c3', category: 'geometric', kind: 'coincident', entityIds: ['bc_p2', 'bc_p3'], pointIndices: [0, 0] },
      { id: 'bc_c2', category: 'geometric', kind: 'coincident', entityIds: ['bc_p1', 'bc_p2'], pointIndices: [0, 0] },
      { id: 'bc_c1', category: 'geometric', kind: 'coincident', entityIds: ['bc_p0', 'bc_p1'], pointIndices: [0, 0] },
      { id: 'bc_fix', category: 'geometric', kind: 'fix', entityIds: ['bc_p4'] },
      ...Array.from({ length: 123 }, (_, i) => ({
        id: `bc_sc${i}`,
        category: 'geometric' as const,
        kind: 'coincident' as const,
        entityIds: [`bc_sp${i}`, 'bc_p4'],
        pointIndices: [0, 0],
      })),
    ];
    expect(bigChain.constraints.length).toBe(129);
    const bigDragged = {
      ...bigChain,
      entities: bigChain.entities.map((e) => (e.id === 'bc_ln' ? { ...e, p2: pt(10, 5) } : e)),
    };
    const bigComp = extractConstraintComponent(bigChain, ['bc_ln'], 512);
    expect(bigComp.exceededCap).toBe(false);
    const bigPreviewDoc = {
      ...bigDragged,
      entities: bigDragged.entities.filter((e) => bigComp.entityIds.has(e.id)),
      constraints: bigComp.constraints,
    };
    const bigPrevSolved = solveWithPriorityFallback(bigPreviewDoc, 160, 1e-6, {
      priorityEntityIds: new Set(['bc_ln']),
      skipAssociativeSync: true,
    }).result;
    const bigCommitSolved = solveConstraintsSafe(bigDragged, { priorityEntityIds: new Set(['bc_ln']) });
    const prevEnd = (bigPrevSolved.doc.entities.find((e) => e.id === 'bc_ln') as LineEntity).p2;
    const commitEnd = (bigCommitSolved.doc.entities.find((e) => e.id === 'bc_ln') as LineEntity).p2;
    expect(bigPrevSolved.converged).toBe(true);
    expect(bigCommitSolved.converged).toBe(true);
    expect(dist(prevEnd, commitEnd)).toBeLessThan(1e-6);

    // 43. Round 16: Inference validates at exact 1e-6 tolerance so fixed (0,0)-(10,0.0005) never saves unsatisfiable Horizontal!
    const unsatDoc = createBlankDocument();
    unsatDoc.settings.inferConstraints = true;
    unsatDoc.entities = [
      { ...base, id: 'ufp1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'ufp2', type: 'point', position: pt(10, 0.0005) },
    ];
    unsatDoc.constraints = [
      { id: 'uf1', category: 'geometric', kind: 'fix', entityIds: ['ufp1'] },
      { id: 'uf2', category: 'geometric', kind: 'fix', entityIds: ['ufp2'] },
    ];
    const unsatScr = runCadScript(['LINE', '0,0', '10,0.0005', ''].join('\n'), unsatDoc);
    expect(unsatScr.error).toBeUndefined();
    expect((unsatScr.doc.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);
    expect((unsatScr.doc.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);
    expect(solveConstraintsSafe(unsatScr.doc).rolledBack).toBe(false);
    const unsatLisp = runAutoLisp(`(command "LINE" '(0 0) '(10 0.0005) "")`, unsatDoc);
    expect(unsatLisp.error).toBeUndefined();
    expect((unsatLisp.doc.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);
    expect(solveConstraintsSafe(unsatLisp.doc).rolledBack).toBe(false);

    // 45. Round 16: Unlocking a locked layer re-solves its unsatisfied constrained entities (matching 3bd7fa3)!
    const unlockDoc = createBlankDocument();
    unlockDoc.layers = unlockDoc.layers.map((l) => (l.name === '0' ? { ...l, locked: true } : l));
    unlockDoc.entities = [mkLine('ul_ln', 0, 0, 10, 5)];
    unlockDoc.constraints = [{ id: 'ul_h', category: 'geometric', kind: 'horizontal', entityIds: ['ul_ln'] }];
    const unlockRes = runCadScript(['-LAYER', 'UNLOCK', '0', ''].join('\n'), unlockDoc);
    expect(unlockRes.error).toBeUndefined();
    const unlockedLine = unlockRes.doc.entities.find((e): e is LineEntity => e.id === 'ul_ln')!;
    expect(Math.abs(unlockedLine.p2.y - unlockedLine.p1.y)).toBeLessThan(1e-4);

    // 46. Round 16: Huge >1e6 grip drag triggers identical displacement rejection in preview helper and solveConstraintsSafe!
    const hugeDoc = createBlankDocument();
    hugeDoc.entities = [mkLine('hd_ln', 0, 0, 10, 0)];
    hugeDoc.constraints = [{ id: 'hd_h', category: 'geometric', kind: 'horizontal', entityIds: ['hd_ln'] }];
    const hugeDragged = {
      ...hugeDoc,
      entities: [mkLine('hd_ln', 0, 0, 10, 2_000_000)],
    };
    const hugePrevSolve = solveWithPriorityFallback(hugeDragged, 160, 1e-6, {
      priorityEntityIds: new Set(['hd_ln']),
      skipAssociativeSync: true,
    }).result;
    const hugeCommitSolve = solveConstraintsSafe(hugeDragged, { priorityEntityIds: new Set(['hd_ln']) });
    expect(hugeCommitSolve.rolledBack).toBe(true);
    expect(hasExceededMaxDisplacement(hugeDragged.entities, hugePrevSolve.doc.entities)).toBe(true);

    // 47. Round 16: Perpendicular OSNAP onto a vertical line previews only Horizontal (matching commit)!
    const perpVertDoc = createBlankDocument();
    perpVertDoc.settings.inferConstraints = true;
    perpVertDoc.entities = [mkLine('vref', 10, -20, 10, 20)];
    const perpVertPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0),
      snap: { kind: 'perpendicular', point: pt(10, 0), label: 'Perpendicular', guides: [], entityId: 'vref' },
      doc: perpVertDoc,
      zoom: 2,
    });
    expect(perpVertPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(perpVertPrev.inferred.some((p) => p.kind === 'perpendicular')).toBe(false);

    // 48. Round 16: AUTOCONSTRAINT solves only its newly constrained component and never disturbs unrelated entities!
    const autoDoc = createBlankDocument();
    autoDoc.entities = [mkLine('ac_sel', 0, 0, 10, 0), mkLine('ac_other', 0, 50, 10, 55)];
    autoDoc.constraints = [{ id: 'ac_other_h', category: 'geometric', kind: 'horizontal', entityIds: ['ac_other'] }];
    const autoCmd = startCommand('AUTOCONSTRAINT', autoDoc, new Set(['ac_sel']));
    expect(autoCmd.docPatch).toBeDefined();
    const afterAuto = autoCmd.docPatch!(autoDoc);
    const otherAfterAuto = afterAuto.entities.find((e): e is LineEntity => e.id === 'ac_other')!;
    expect(otherAfterAuto.p2.y).toBe(55);
    const selAfterAuto = afterAuto.entities.find((e): e is LineEntity => e.id === 'ac_sel')!;
    expect(Math.abs(selAfterAuto.p2.y - selAfterAuto.p1.y)).toBeLessThan(1e-4);

    // 49. Round 16: LINE `U` while M2P is half-entered clears pointModifier cleanly!
    const m2pUndoRes = runCadScript(['LINE', '0,0', '10,0', 'M2P', '20,20', 'U', '30,0', ''].join('\n'), createBlankDocument());
    expect(m2pUndoRes.error).toBeUndefined();
    const m2pUndoLines = m2pUndoRes.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(m2pUndoLines.length).toBe(1);
    expect(dist(m2pUndoLines[0].p1, pt(0, 0))).toBeLessThan(1e-6);
    expect(dist(m2pUndoLines[0].p2, pt(30, 0))).toBeLessThan(1e-6);

    // 51. Round 17: Inference drops collapsing 2nd coincidence on (-0.0004,0)->(0.0004,0) near two FIX points (0,0) & (5e-7,0)!
    const noCollapseDoc = createBlankDocument();
    noCollapseDoc.settings.inferConstraints = true;
    noCollapseDoc.entities = [
      { ...base, id: 'nc1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'nc2', type: 'point', position: pt(5e-7, 0) },
    ];
    noCollapseDoc.constraints = [
      { id: 'ncf1', category: 'geometric', kind: 'fix', entityIds: ['nc1'] },
      { id: 'ncf2', category: 'geometric', kind: 'fix', entityIds: ['nc2'] },
    ];
    const ncScr = runCadScript(['LINE', '-0.0004,0', '0.0004,0', ''].join('\n'), noCollapseDoc);
    expect(ncScr.error).toBeUndefined();
    const ncLines = ncScr.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(ncLines.length).toBe(1);
    expect(dist(ncLines[0].p1, ncLines[0].p2)).toBeGreaterThan(1e-4);

    // 52. Round 17: AUTOCONSTRAINT validates candidates per-component so a FIX-locked line never drops a free line's constraint or logs false success!
    const autoMixDoc = createBlankDocument();
    autoMixDoc.entities = [mkLine('am_fix', 0, 0, 10, 0.000005), mkLine('am_free', 50, 50, 65, 50)];
    autoMixDoc.constraints = [{ id: 'am_f', category: 'geometric', kind: 'fix', entityIds: ['am_fix'] }];
    const autoMixCmd = startCommand('AUTOCONSTRAINT', autoMixDoc, new Set(['am_fix', 'am_free']));
    expect(autoMixCmd.docPatch).toBeDefined();
    const afterAutoMix = autoMixCmd.docPatch!(autoMixDoc);
    expect((afterAutoMix.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('am_free'))).toBe(true);
    expect((afterAutoMix.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('am_fix'))).toBe(false);
    const autoFixOnlyCmd = startCommand('AUTOCONSTRAINT', autoMixDoc, new Set(['am_fix']));
    expect(autoFixOnlyCmd.docPatch).toBeUndefined();
    expect(autoFixOnlyCmd.logs?.some((l) => /No new constraints|nothing was added/.test(l))).toBe(true);

    // 53. Round 17: Live LINE preview between fixed (0,0) & (10,0.0005) omits Horizontal, AND 1-seg PLINE commit keeps both coincidences!
    const unsatPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'ufp2', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'ufp1', pointIndex: 0 },
      doc: unsatDoc,
      zoom: 2,
    });
    expect(unsatPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    expect(unsatPrev.inferred.filter((p) => p.kind === 'coincident').length).toBe(2);

    const unsatPlineScr = runCadScript(['PLINE', '0,0', '10,0.0005', ''].join('\n'), unsatDoc);
    expect(unsatPlineScr.error).toBeUndefined();
    expect((unsatPlineScr.doc.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);
    expect((unsatPlineScr.doc.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);

    // 54. Round 17: 513-constraint open polyline uncapped component extraction matches commit solve 1:1!
    const bigPolyDoc = createBlankDocument();
    const polyVerts514 = Array.from({ length: 514 }, (_, i) => ({ x: i, y: 0 }));
    bigPolyDoc.entities = [{ ...base, id: 'bp513', type: 'polyline', vertices: polyVerts514, closed: false }];
    bigPolyDoc.constraints = Array.from({ length: 513 }, (_, i) => ({
      id: `bph_${i}`,
      category: 'geometric' as const,
      kind: 'horizontal' as const,
      entityIds: ['bp513'],
      pointIndices: [i, i + 1],
    }));
    const bigPolyComp = extractConstraintComponent(bigPolyDoc, ['bp513']);
    expect(bigPolyComp.exceededCap).toBe(false);
    expect(bigPolyComp.constraints.length).toBe(513);

    // 55. Round 17: PLINE `U` at 1 vertex clears half-entered M2P modifier cleanly!
    const plineM2pUndo = runCadScript(['PLINE', '0,0', 'M2P', '10,10', 'U', '30,0', ''].join('\n'), createBlankDocument());
    expect(plineM2pUndo.error).toBeUndefined();
    const plineM2pEnt = plineM2pUndo.doc.entities.find((e): e is PolylineEntity => e.type === 'polyline');
    expect(plineM2pEnt).toBeDefined();
    expect(plineM2pEnt!.vertices.length).toBe(2);
    expect(dist(plineM2pEnt!.vertices[1], pt(30, 0))).toBeLessThan(1e-6);

    // 56. Round 18: Inference uses strictOnly=false collapse rule matching solveWithPriorityFallback on (0,0) & (1.3e-6,0)!
    const relCollapseDoc = createBlankDocument();
    relCollapseDoc.settings.inferConstraints = true;
    relCollapseDoc.entities = [
      { ...base, id: 'rc1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'rc2', type: 'point', position: pt(1.3e-6, 0) },
    ];
    relCollapseDoc.constraints = [
      { id: 'rcf1', category: 'geometric', kind: 'fix', entityIds: ['rc1'] },
      { id: 'rcf2', category: 'geometric', kind: 'fix', entityIds: ['rc2'] },
    ];
    const rcScr = runCadScript(['LINE', '-0.0009,0', '0.0009,0', ''].join('\n'), relCollapseDoc);
    expect(rcScr.error).toBeUndefined();
    const rcLines = rcScr.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(rcLines.length).toBe(1);
    expect(dist(rcLines[0].p1, rcLines[0].p2)).toBeGreaterThan(1e-4);

    // 58. Round 18: Multi-segment PLINE live preview suppresses false Horizontal badge on 2nd edge between fixed (0,0) & (10,0.0005)!
    const plineSeg2Prev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'line',
      commandPoints: [pt(-2, 3), pt(0, 0)],
      polyVerts: [pt(-2, 3), pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'ufp2', pointIndex: 0 },
      startSnap: null,
      accumulatedPreviews: [
        {
          kind: 'coincident',
          glyph: '●',
          label: 'Coincident',
          anchorWorld: pt(0, 0),
          targetEntityId: 'ufp1',
          targetPointIndex: 0,
          sourcePointIndex: 1,
        },
      ],
      doc: unsatDoc,
      zoom: 2,
    });
    expect(plineSeg2Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    expect(plineSeg2Prev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'ufp2')).toBe(true);
  });

  // Scenarios 44, 50 and 57 used to run inside Round 5's single test (58 scenarios under one 15 s timeout). Each one
  // drives a chain of 400+ segments, so on a busy PC the bundle overran the timeout; every check is kept as it was.
  it('Round 16: LINE C closes cleanly with zero gap on a 401-segment chain (#44)', () => {
    // 44. Round 16: LINE C closes cleanly with zero gap even on a >400-segment chain!
    const longChainDoc = createBlankDocument();
    longChainDoc.settings.inferConstraints = true;
    const longChainTokens = ['LINE', '0,0'];
    for (let x = 1; x <= 401; x++) longChainTokens.push(`${x},0`);
    longChainTokens.push('@0,1000000', 'C');
    const longChainRes = runCadScript(longChainTokens.join('\n'), longChainDoc);
    expect(longChainRes.error).toBeUndefined();
    const longLines = longChainRes.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(longLines.length).toBe(403);
    expect(dist(longLines[longLines.length - 1].p2, longLines[0].p1)).toBeLessThan(1e-4);
  });

  it('Round 17: LINE C starting with a MID snap closes with zero gap across 401 segments (#50)', () => {
    const emptySel = new Set<string>();
    // 50. Round 17: LINE C starting with MID snap on (-10,0)->(10,0) across >400 segments closes with zero gap!
    const midChainDoc = createBlankDocument();
    midChainDoc.settings.inferConstraints = true;
    midChainDoc.entities = [mkLine('mid_ref', -10, 0, 10, 0)];
    let midState = startCommand('LINE', midChainDoc, emptySel).nextState!;
    let midDoc = midChainDoc;
    midState = handleCommandPoint(midState, pt(0, 0), midDoc, 2, {
      endSnap: { kind: 'midpoint', point: pt(0, 0), label: 'Midpoint', guides: [], entityId: 'mid_ref' },
    }).nextState!;
    for (let x = 1; x <= 401; x++) {
      const stepRes = handleCommandPoint(midState, pt(x, 0), midDoc, 2);
      midDoc = stepRes.docPatch!(midDoc);
      midState = stepRes.nextState!;
    }
    const tallRes = handleCommandPoint(midState, pt(401, 1_000_000), midDoc, 2);
    midDoc = tallRes.docPatch!(midDoc);
    midState = tallRes.nextState!;
    const closeMidRes = handleCommandInput(midState, 'C', midDoc, null, 2);
    midDoc = closeMidRes.docPatch!(midDoc);
    const solvedMid = solveConstraintsSafe(midDoc, { scopeEntityIds: new Set([midDoc.entities[midDoc.entities.length - 1].id]) });
    expect(solvedMid.rolledBack).toBe(false);
    const midChainLines = solvedMid.doc.entities.filter((e): e is LineEntity => e.type === 'line' && e.id !== 'mid_ref');
    expect(midChainLines.length).toBe(403);
    expect(dist(midChainLines[midChainLines.length - 1].p2, midChainLines[0].p1)).toBeLessThan(1e-4);
  });

  it('Round 18: AUTOCONSTRAINT on 100 parallel horizontal lines gives each one Horizontal and grows pairwise, not worse (#57)', () => {
    // 57. Round 18: AUTOCONSTRAINT on 100 parallel horizontal lines (9,900 candidates) runs in well under 1 second!
    const mkPerfDoc = (n: number) => {
      const d = createBlankDocument();
      d.entities = Array.from({ length: n }, (_, i) => mkLine(`pl_${i}`, 0, i * 10, 100, i * 10 + 1e-6));
      return d;
    };
    const perfAfter = runOnce(() => mkPerfDoc(100), autoConstrainAll).result;
    // Each separate line just gets Horizontal (no implied pairwise "parallel" links between unrelated lines).
    expect((perfAfter.constraints ?? []).length).toBe(100);
    // AUTOCONSTRAINT weighs every pair of lines (n(n-1) candidates, 9,900 here), so it is quadratic by design: 4x the
    // lines gives about 16-21. The limit 4^2.5 (32) lies between quadratic and cubic, so a regression to cubic fails.
    expectGrowthUnder('#57 AUTOCONSTRAINT n parallel lines', [50, 200], mkPerfDoc, autoConstrainAll, AUTOCONSTRAINT_PAIRWISE_LIMIT);
  });

  it('Rounds 19-21: AUTOCONSTRAINT scale/budget/isolation & preview fixed-anchor parity (#59-#71)', () => {
    const unsatDoc = createBlankDocument();
    unsatDoc.settings.inferConstraints = true;
    unsatDoc.entities = [
      { ...base, id: 'ufp1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'ufp2', type: 'point', position: pt(10, 0.0005) },
    ];
    unsatDoc.constraints = [
      { id: 'uf1', category: 'geometric', kind: 'fix', entityIds: ['ufp1'] },
      { id: 'uf2', category: 'geometric', kind: 'fix', entityIds: ['ufp2'] },
    ];

    // 59. Round 19: AUTOCONSTRAINT on 400 parallel lines (160,000 constraints) does not throw RangeError!
    const huge400Doc = createBlankDocument();
    huge400Doc.entities = Array.from({ length: 400 }, (_, i) => mkLine(`h400_${i}`, 0, i * 10, 100, i * 10));
    const huge400Cmd = startCommand('AUTOCONSTRAINT', huge400Doc, new Set());
    expect(huge400Cmd.docPatch).toBeDefined();
    const huge400After = huge400Cmd.docPatch!(huge400Doc);
    // Owner review 2026-12: unrelated parallel lines are NOT linked pairwise any more — each just gets Horizontal.
    expect((huge400After.constraints ?? []).length).toBe(400);
    expect((huge400After.constraints ?? []).every((c) => c.kind === 'horizontal')).toBe(true);

    // 60. Round 19: AUTOCONSTRAINT with 100 lines where odd lines have +9e-6 noise + FIX completes in well under 1 second!
    const mkNoisyFixDoc = (n: number) => {
      const d = createBlankDocument();
      d.entities = Array.from({ length: n }, (_, i) => mkLine(`nf_${i}`, 0, i * 10, 100, i * 10 + (i % 2 === 1 ? 9e-6 : 0)));
      d.constraints = Array.from({ length: n / 2 }, (_, k) => ({
        id: `nfx_${k}`,
        category: 'geometric' as const,
        kind: 'fix' as const,
        entityIds: [`nf_${k * 2 + 1}`],
      }));
      return d;
    };
    const noisyAfter = runOnce(() => mkNoisyFixDoc(100), autoConstrainAll).result;
    // Pairwise like #57, so the same quadratic-to-cubic limit.
    expectGrowthUnder('#60 AUTOCONSTRAINT n noisy lines + FIX', [50, 200], mkNoisyFixDoc, autoConstrainAll, AUTOCONSTRAINT_PAIRWISE_LIMIT);
    expect((noisyAfter.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('nf_0'))).toBe(true);
    expect((noisyAfter.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('nf_1'))).toBe(false);

    // 61. Round 19: AUTOCONSTRAINT skips pre-existing broken component q0 so healthy parallel lines q1..q39 still get constrained!
    const brokenQDoc = createBlankDocument();
    brokenQDoc.entities = Array.from({ length: 40 }, (_, i) => mkLine(`q_${i}`, 0, i * 10, 100, i * 10));
    brokenQDoc.constraints = [
      { id: 'qf0', category: 'geometric', kind: 'fix', entityIds: ['q_0'] },
      { id: 'qd0', category: 'dimensional', kind: 'distance', entityIds: ['q_0'], targetValue: 50, expression: '50' },
    ];
    const brokenQCmd = startCommand('AUTOCONSTRAINT', brokenQDoc, new Set());
    expect(brokenQCmd.docPatch).toBeDefined();
    const brokenQAfter = brokenQCmd.docPatch!(brokenQDoc);
    expect((brokenQAfter.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('q_1'))).toBe(true);
    expect((brokenQAfter.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('q_0'))).toBe(false);

    // 62. Round 19: PLINE Arc collinear continuation between fixed (0,0) & (10,0.0005) suppresses false Horizontal badge!
    const plineArcFixedPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'arc',
      commandPoints: [pt(-10, -0.0005), pt(0, 0)],
      polyVerts: [pt(-10, -0.0005), pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'ufp2', pointIndex: 0 },
      startSnap: null,
      accumulatedPreviews: [
        {
          kind: 'coincident',
          glyph: '●',
          label: 'Coincident',
          anchorWorld: pt(0, 0),
          targetEntityId: 'ufp1',
          targetPointIndex: 0,
          sourcePointIndex: 1,
        },
      ],
      doc: unsatDoc,
      zoom: 2,
    });
    expect(plineArcFixedPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 63. Round 19: Multi-hop (2-hop) coincident chain to fixed anchor suppresses false Horizontal preview badge!
    const twoHopDoc = createBlankDocument();
    twoHopDoc.settings.inferConstraints = true;
    twoHopDoc.entities = [
      { ...base, id: 'th_p1', type: 'point', position: pt(0, 0) },
      { ...base, id: 'th_p2', type: 'point', position: pt(10, 0.0005) },
      mkLine('th_l1', -5, -5, 0, 0),
      mkLine('th_l2', 0, 0, -5, 5),
    ];
    twoHopDoc.constraints = [
      { id: 'th_f1', category: 'geometric', kind: 'fix', entityIds: ['th_p1'] },
      { id: 'th_f2', category: 'geometric', kind: 'fix', entityIds: ['th_p2'] },
      { id: 'th_c1', category: 'geometric', kind: 'coincident', entityIds: ['th_p1', 'th_l1'], pointIndices: [0, 1] },
      { id: 'th_c2', category: 'geometric', kind: 'coincident', entityIds: ['th_l1', 'th_l2'], pointIndices: [1, 0] },
    ];
    const twoHopPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'th_p2', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'th_l2', pointIndex: 0 },
      doc: twoHopDoc,
      zoom: 2,
    });
    expect(twoHopPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 64. Round 20: AUTOCONSTRAINT on 2 selected free lines in a 10,000-fixed-line drawing finishes in <250ms (was 12s)!
    const mkTenKDoc = (n: number) => {
      const d = createBlankDocument();
      d.entities = [
        ...Array.from({ length: n }, (_, i) => mkLine(`tk_f${i}`, i * 20, 1000, i * 20 + 10, 1000)),
        mkLine('tk_free0', 0, 0, 50, 0),
        mkLine('tk_free1', 0, 20, 50, 20),
      ];
      d.constraints = Array.from({ length: n }, (_, i) => ({
        id: `tk_fc${i}`,
        category: 'geometric' as const,
        kind: 'fix' as const,
        entityIds: [`tk_f${i}`],
      }));
      return d;
    };
    const autoConstrainFree = (d: CadDocument) => {
      const tenKCmd = startCommand('AUTOCONSTRAINT', d, new Set(['tk_free0', 'tk_free1']));
      expect(tenKCmd.docPatch).toBeDefined();
      return tenKCmd.docPatch!(d);
    };
    // Sizes 5,000 and 20,000: at 2,500 the small run takes ~3 ms and its timer noise dominated the ratio.
    expectGrowthUnder('#64 AUTOCONSTRAINT 2 free lines among n fixed lines', [5_000, 20_000], mkTenKDoc, autoConstrainFree, 12);
    const tenKTiming = runOnce(() => mkTenKDoc(10_000), autoConstrainFree);
    const tenKAfter = tenKTiming.result;
    // 2 x Horizontal; the two separate lines are no longer linked by implied parallel/equal pairs.
    expect((tenKAfter.constraints ?? []).length).toBe(10_002);

    // 65. Round 20: Indexed FIX (`pointIndices: [0]`) AND free lines with `verticalDist=9e-6` are prefiltered cleanly!
    const idxFixDoc = createBlankDocument();
    idxFixDoc.entities = Array.from({ length: 100 }, (_, i) =>
      mkLine(`ix_${i}`, 0, i * 10, 100, i * 10 + (i % 2 === 1 ? 9e-6 : 0)),
    );
    idxFixDoc.constraints = Array.from({ length: 50 }, (_, k) => ({
      id: `ixf_${k}`,
      category: 'geometric' as const,
      kind: 'fix' as const,
      entityIds: [`ix_${k * 2 + 1}`],
      pointIndices: [0],
    }));
    const idxCmd = startCommand('AUTOCONSTRAINT', idxFixDoc, new Set());
    expect(idxCmd.docPatch).toBeDefined();
    const idxAfter = idxCmd.docPatch!(idxFixDoc);
    // 50 existing FIX + 50 Horizontal on the free lines (no implied pairwise links between separate lines).
    expect((idxAfter.constraints ?? []).length).toBe(100);

    const vdistDoc = createBlankDocument();
    vdistDoc.entities = Array.from({ length: 60 }, (_, i) =>
      mkLine(`vd_${i}`, 0, i * 10, 50 + i, i * 10 + (i % 2 === 1 ? 9e-6 : 0)),
    );
    vdistDoc.constraints = Array.from({ length: 30 }, (_, k) => ({
      id: `vdc_${k}`,
      category: 'dimensional' as const,
      kind: 'verticalDist' as const,
      entityIds: [`vd_${k * 2 + 1}`],
      targetValue: 9e-6,
      expression: '0.000009',
    }));
    const vdCmd = startCommand('AUTOCONSTRAINT', vdistDoc, new Set());
    expect(vdCmd.docPatch).toBeDefined();
    const vdAfter = vdCmd.docPatch!(vdistDoc);
    const vdHorizFree = (vdAfter.constraints ?? []).filter((c) => c.kind === 'horizontal').length;
    expect(vdHorizFree).toBe(30);
    // Separate lines are no longer linked by implied parallel pairs (owner review 2026-12: no redundant constraints).
    const vdEvenIds = new Set(Array.from({ length: 30 }, (_, k) => `vd_${k * 2}`));
    const vdCleanPairs = (vdAfter.constraints ?? []).filter(
      (c) => c.kind === 'parallel' && c.entityIds.every((id) => vdEvenIds.has(id)),
    ).length;
    expect(vdCleanPairs).toBe(0);

    // 66. Round 20: Mixed (fixed, free) coincident pair at 9e-6 gap converges cleanly in 16-iter prefilter!
    const mixCoincDoc = createBlankDocument();
    mixCoincDoc.entities = [mkLine('mc_fix', 0, 0, 100, 0), mkLine('mc_free', 100, 9e-6, 200, 9e-6)];
    mixCoincDoc.constraints = [{ id: 'mcf', category: 'geometric', kind: 'fix', entityIds: ['mc_fix'] }];
    const mcCmd = startCommand('AUTOCONSTRAINT', mixCoincDoc, new Set(['mc_fix', 'mc_free']));
    expect(mcCmd.docPatch).toBeDefined();
    const mcAfter = mcCmd.docPatch!(mixCoincDoc);
    expect((mcAfter.constraints ?? []).some((c) => c.kind === 'coincident')).toBe(true);
    expect((mcAfter.constraints ?? []).some((c) => c.kind === 'horizontal' && c.entityIds.includes('mc_free'))).toBe(true);

    // 67. Round 20: Hub with 66 coincident endpoints (fixed neighbor LAST) suppresses Horizontal identically,
    //     and omitted pointIndices on coincident does NOT falsely pin line's opposite endpoint!
    const hubDoc = createBlankDocument();
    hubDoc.settings.inferConstraints = true;
    hubDoc.entities = [
      mkLine('hub_seed', -10, 0, 0, 0),
      ...Array.from({ length: 66 }, (_, i) => ({ ...base, id: `hub_n${i}`, type: 'point' as const, position: pt(0, 0) })),
      { ...base, id: 'hub_end', type: 'point' as const, position: pt(10, 0.0005) },
    ];
    hubDoc.constraints = [
      ...Array.from({ length: 66 }, (_, i) => ({
        id: `hub_c${i}`,
        category: 'geometric' as const,
        kind: 'coincident' as const,
        entityIds: ['hub_seed', `hub_n${i}`],
        pointIndices: [1, 0],
      })),
      { id: 'hub_f_last', category: 'geometric', kind: 'fix', entityIds: ['hub_n65'] },
      { id: 'hub_f_end', category: 'geometric', kind: 'fix', entityIds: ['hub_end'] },
    ];
    const hubPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'hub_end', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'hub_seed', pointIndex: 1 },
      doc: hubDoc,
      zoom: 2,
    });
    expect(hubPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 68. Round 20: PLINE intermediate vertex snapped to fixed circle center suppresses Horizontal in straight & Arc modes!
    const plCenterDoc = createBlankDocument();
    plCenterDoc.settings.inferConstraints = true;
    plCenterDoc.entities = [
      { ...base, id: 'plc_c', type: 'circle', center: pt(0, 0), radius: 5 },
      { ...base, id: 'plc_p', type: 'point', position: pt(10, 0.0005) },
    ];
    plCenterDoc.constraints = [
      { id: 'plc_fc', category: 'geometric', kind: 'fix', entityIds: ['plc_c'] },
      { id: 'plc_fp', category: 'geometric', kind: 'fix', entityIds: ['plc_p'] },
    ];
    const accPrev = [
      {
        kind: 'coincident' as const,
        glyph: '◎',
        label: 'Coincident',
        anchorWorld: pt(0, 0),
        targetEntityId: 'plc_c',
        targetPointIndex: 2,
        sourcePointIndex: 1,
      },
    ];
    const plCenterStraight = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'line',
      commandPoints: [pt(-10, -0.0005), pt(0, 0)],
      polyVerts: [pt(-10, -0.0005), pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'plc_p', pointIndex: 0 },
      accumulatedPreviews: accPrev,
      doc: plCenterDoc,
      zoom: 2,
    });
    expect(plCenterStraight.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    const plCenterArc = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'arc',
      commandPoints: [pt(-10, -0.0005), pt(0, 0)],
      polyVerts: [pt(-10, -0.0005), pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'plc_p', pointIndex: 0 },
      accumulatedPreviews: accPrev,
      doc: plCenterDoc,
      zoom: 2,
    });
    expect(plCenterArc.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 69. Round 21: Unindexed coincident on arc center & closest line endpoints matches solver.ts 1:1!
    const unidxArcDoc = createBlankDocument();
    unidxArcDoc.settings.inferConstraints = true;
    unidxArcDoc.entities = [
      { ...base, id: 'ua_arc', type: 'arc', center: pt(0, 0), radius: 5, startAngle: 0, endAngle: Math.PI * 0.5 },
      { ...base, id: 'ua_fp0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'ua_fp1', type: 'point', position: pt(10, 0.0005) },
      mkLine('ua_fixed_l', 0, 0, 10, 0),
      mkLine('ua_free_l', 20, 5, 10, 0),
      { ...base, id: 'ua_fp2', type: 'point', position: pt(40, 5.0001) },
    ];
    unidxArcDoc.constraints = [
      { id: 'ua_f0', category: 'geometric', kind: 'fix', entityIds: ['ua_fp0'] },
      { id: 'ua_f1', category: 'geometric', kind: 'fix', entityIds: ['ua_fp1'] },
      { id: 'ua_f2', category: 'geometric', kind: 'fix', entityIds: ['ua_fp2'] },
      { id: 'ua_fl', category: 'geometric', kind: 'fix', entityIds: ['ua_fixed_l'] },
      // Unindexed coincident: arc center (#2) to ua_fp0 (#0), and ua_free_l#1 to ua_fixed_l#1
      { id: 'ua_c_arc', category: 'geometric', kind: 'coincident', entityIds: ['ua_arc', 'ua_fp0'] },
      { id: 'ua_c_ln', category: 'geometric', kind: 'coincident', entityIds: ['ua_free_l', 'ua_fixed_l'] },
    ];
    const unidxArcPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'ua_fp1', pointIndex: 0 },
      startSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'ua_arc', pointIndex: 2 },
      doc: unidxArcDoc,
      zoom: 2,
    });
    expect(unidxArcPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    // ua_free_l#0 (20,5) is FREE (only #1 is pinned to ua_fixed_l#1), so Horizontal to ua_fp2 (40, 5.0001) MUST still preview!
    const unidxFreeEndPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(20, 5)],
      basePoint: pt(20, 5),
      cursorWorld: pt(40, 5.0001),
      snap: { kind: 'node', point: pt(40, 5.0001), label: 'Node', guides: [], entityId: 'ua_fp2', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(20, 5), label: 'Endpoint', guides: [], entityId: 'ua_free_l', pointIndex: 0 },
      doc: unidxArcDoc,
      zoom: 2,
    });
    expect(unidxFreeEndPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 70. Round 21: Hub with 2,050 coincident endpoints (fixed neighbor LAST) is 100% constraint-order independent!
    const megaHubDoc = createBlankDocument();
    megaHubDoc.settings.inferConstraints = true;
    megaHubDoc.entities = [
      mkLine('mh_seed', -10, 0, 0, 0),
      ...Array.from({ length: 2050 }, (_, i) => ({ ...base, id: `mh_n${i}`, type: 'point' as const, position: pt(0, 0) })),
      { ...base, id: 'mh_end', type: 'point', position: pt(10, 0.0005) },
    ];
    megaHubDoc.constraints = [
      ...Array.from({ length: 2050 }, (_, i) => ({
        id: `mh_c${i}`,
        category: 'geometric' as const,
        kind: 'coincident' as const,
        entityIds: ['mh_seed', `mh_n${i}`],
        pointIndices: [1, 0],
      })),
      { id: 'mh_f_last', category: 'geometric', kind: 'fix', entityIds: ['mh_n2049'] },
      { id: 'mh_f_end', category: 'geometric', kind: 'fix', entityIds: ['mh_end'] },
    ];
    const megaHubPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'mh_end', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'mh_seed', pointIndex: 1 },
      doc: megaHubDoc,
      zoom: 2,
    });
    expect(megaHubPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 71. Round 21: Zero-accepted AUTOCONSTRAINT that exhausts budget explicitly reports skippedByBudget in log!
    const budgetZeroDoc = createBlankDocument();
    const bzEntities: typeof budgetZeroDoc.entities = [];
    const bzCons: ParametricConstraint[] = [];
    for (let i = 0; i < 50; i++) {
      const y = i * 10;
      const dy = 4e-6 + i * 1e-7;
      bzEntities.push(
        { ...base, id: `bz_a${i}`, type: 'point', position: pt(0, y) },
        { ...base, id: `bz_b${i}`, type: 'point', position: pt(100, y + dy) },
        mkLine(`bz_l${i}`, 0, y, 100, y + dy),
      );
      bzCons.push(
        { id: `bz_fa${i}`, category: 'geometric', kind: 'fix', entityIds: [`bz_a${i}`] },
        { id: `bz_fb${i}`, category: 'geometric', kind: 'fix', entityIds: [`bz_b${i}`] },
        { id: `bz_ca${i}`, category: 'geometric', kind: 'coincident', entityIds: [`bz_a${i}`, `bz_l${i}`], pointIndices: [0, 0] },
        { id: `bz_cb${i}`, category: 'geometric', kind: 'coincident', entityIds: [`bz_b${i}`, `bz_l${i}`], pointIndices: [0, 1] },
      );
    }
    budgetZeroDoc.entities = bzEntities;
    budgetZeroDoc.constraints = bzCons;
    const bzCmd = startCommand('AUTOCONSTRAINT', budgetZeroDoc, new Set(Array.from({ length: 50 }, (_, i) => `bz_l${i}`)));
    expect(bzCmd.docPatch).toBeUndefined();
    // The lines are already fully determined by their fixed end points, so the rank filter proposes nothing at all
    // (previously: 50 conflicting Horizontal candidates exhausted the solve budget).
    expect(bzCmd.logs?.some((l) => l.includes('No new constraints'))).toBe(true);
  }, 45000);

  it('Round 22: AUTOCONSTRAINT clean-first ordering, lazy fixed-anchor BFS & rigid arc parity (#72-#74)', () => {
    // 72. Round 22: Clean free lines combined with 50 pinned-failing lines STILL get ALL 30 horizontals + ALL 435 clean parallel pairs regardless of entity order!
    const mixedFree80Doc = createBlankDocument();
    const bzEntities: typeof mixedFree80Doc.entities = [];
    const bzCons: ParametricConstraint[] = [];
    for (let i = 0; i < 50; i++) {
      const y = i * 10;
      const dy = 4e-6 + i * 1e-7;
      bzEntities.push(
        { ...base, id: `bz_a${i}`, type: 'point', position: pt(0, y) },
        { ...base, id: `bz_b${i}`, type: 'point', position: pt(100, y + dy) },
        mkLine(`bz_l${i}`, 0, y, 100, y + dy),
      );
      bzCons.push(
        { id: `bz_fa${i}`, category: 'geometric', kind: 'fix', entityIds: [`bz_a${i}`] },
        { id: `bz_fb${i}`, category: 'geometric', kind: 'fix', entityIds: [`bz_b${i}`] },
        { id: `bz_ca${i}`, category: 'geometric', kind: 'coincident', entityIds: [`bz_a${i}`, `bz_l${i}`], pointIndices: [0, 0] },
        { id: `bz_cb${i}`, category: 'geometric', kind: 'coincident', entityIds: [`bz_b${i}`, `bz_l${i}`], pointIndices: [0, 1] },
      );
    }
    const free30Lines = Array.from({ length: 30 }, (_, i) => mkLine(`mf_free_${i}`, 0, 1000 + i * 10, 100, 1000 + i * 10));
    mixedFree80Doc.entities = [...bzEntities, ...free30Lines];
    mixedFree80Doc.constraints = [...bzCons];
    const all80Ids = new Set([
      ...Array.from({ length: 50 }, (_, i) => `bz_l${i}`),
      ...Array.from({ length: 30 }, (_, i) => `mf_free_${i}`),
    ]);
    const mfCmd = startCommand('AUTOCONSTRAINT', mixedFree80Doc, all80Ids);
    expect(mfCmd.docPatch).toBeDefined();
    const mfAfter = mfCmd.docPatch!(mixedFree80Doc);
    const free30Set = new Set(Array.from({ length: 30 }, (_, i) => `mf_free_${i}`));
    const mfHoriz = (mfAfter.constraints ?? []).filter((c) => c.kind === 'horizontal' && free30Set.has(c.entityIds[0])).length;
    const mfPairs = (mfAfter.constraints ?? []).filter(
      (c) => c.kind === 'parallel' && c.entityIds.every((id) => free30Set.has(id)),
    ).length;
    expect(mfHoriz).toBe(30);
    // Separate lines are not linked by implied "parallel" pairs (all already horizontal).
    expect(mfPairs).toBe(0);
    // Reversed entity order (free30 first, pinned 50 second) gives identical 30 horizontals + 435 clean pairs!
    const mixedFreeRevDoc = { ...mixedFree80Doc, entities: [...free30Lines, ...bzEntities] };
    const mfRevCmd = startCommand('AUTOCONSTRAINT', mixedFreeRevDoc, all80Ids);
    expect(mfRevCmd.docPatch).toBeDefined();
    const mfRevAfter = mfRevCmd.docPatch!(mixedFreeRevDoc);
    expect((mfRevAfter.constraints ?? []).filter((c) => c.kind === 'horizontal' && free30Set.has(c.entityIds[0])).length).toBe(30);
    expect(
      (mfRevAfter.constraints ?? []).filter((c) => c.kind === 'parallel' && c.entityIds.every((id) => free30Set.has(id))).length,
    ).toBe(0);

    // 73. Round 22: Two unrelated 5,000-vertex polylines with unindexed coincident do NOT stall live drawing preview (<50ms)!
    const mkHugeUnrelDoc = (n: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [
        { ...base, id: 'hp_a', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: 5000 + i, y: 5000 })), closed: false },
        { ...base, id: 'hp_b', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: 5000 + i, y: 5001 })), closed: false },
        { ...base, id: 'hp_p1', type: 'point', position: pt(0, 0) },
        { ...base, id: 'hp_p2', type: 'point', position: pt(10, 0.0005) },
      ];
      d.constraints = [
        { id: 'hp_unidx', category: 'geometric', kind: 'coincident', entityIds: ['hp_a', 'hp_b'] },
        { id: 'hp_f1', category: 'geometric', kind: 'fix', entityIds: ['hp_p1'] },
        { id: 'hp_f2', category: 'geometric', kind: 'fix', entityIds: ['hp_p2'] },
      ];
      return d;
    };
    const hpInfer = (d: CadDocument) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 0.0005),
        snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'hp_p2', pointIndex: 0 },
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'hp_p1', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
    const hpPrev = runOnce(() => mkHugeUnrelDoc(5000), hpInfer).result;
    // Unrelated polylines must not be searched at all, so the cold preview grows at most with the drawing size.
    expectGrowthUnder('#73 two unrelated n-vertex polylines, cold preview', [1250, 5000], mkHugeUnrelDoc, hpInfer);
    expect(hpPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 74. Round 22: 17-hop coincident chain AND rigid arc endpoint-to-fixed-center suppress false Horizontal preview!
    const hop17Doc = createBlankDocument();
    hop17Doc.settings.inferConstraints = true;
    hop17Doc.entities = [
      ...Array.from({ length: 18 }, (_, i) => ({ ...base, id: `h17_p${i}`, type: 'point' as const, position: pt(0, 0) })),
      { ...base, id: 'h17_end', type: 'point', position: pt(10, 0.00005) },
      { ...base, id: 'h17_arc', type: 'arc', center: pt(0, 50), radius: 5, startAngle: 0, endAngle: Math.PI * 0.5 },
      { ...base, id: 'h17_afix', type: 'point', position: pt(0, 50) },
      { ...base, id: 'h17_aend', type: 'point', position: pt(15, 50.0005) },
    ];
    hop17Doc.constraints = [
      ...Array.from({ length: 17 }, (_, i) => ({
        id: `h17_c${i}`,
        category: 'geometric' as const,
        kind: 'coincident' as const,
        entityIds: [`h17_p${i}`, `h17_p${i + 1}`],
        pointIndices: [0, 0],
      })),
      { id: 'h17_f17', category: 'geometric', kind: 'fix', entityIds: ['h17_p17'] },
      { id: 'h17_fend', category: 'geometric', kind: 'fix', entityIds: ['h17_end'] },
      { id: 'h17_faf', category: 'geometric', kind: 'fix', entityIds: ['h17_afix'] },
      { id: 'h17_fae', category: 'geometric', kind: 'fix', entityIds: ['h17_aend'] },
      { id: 'h17_carc', category: 'geometric', kind: 'coincident', entityIds: ['h17_arc', 'h17_afix'], pointIndices: [2, 0] },
    ];
    const hop17Prev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.00005),
      snap: { kind: 'node', point: pt(10, 0.00005), label: 'Node', guides: [], entityId: 'h17_end', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'h17_p0', pointIndex: 0 },
      doc: hop17Doc,
      zoom: 2,
    });
    expect(hop17Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    // Snap to arc endpoint #0 (5, 50) while arc center #2 is coincident with fixed point h17_afix!
    const arcEndPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(5, 50)],
      basePoint: pt(5, 50),
      cursorWorld: pt(15, 50.0005),
      snap: { kind: 'node', point: pt(15, 50.0005), label: 'Node', guides: [], entityId: 'h17_aend', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(5, 50), label: 'Endpoint', guides: [], entityId: 'h17_arc', pointIndex: 0 },
      doc: hop17Doc,
      zoom: 2,
    });
    expect(arcEndPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 75. Round 23/24: Reachable unindexed 5,000-vertex polyline coincident resolves via 2D KD-tree (<80ms) and caches across moves!
    const mkReachPolyDoc = (n: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [
        { ...base, id: 'rp_a', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: i, y: i === 0 ? 0 : 100 })), closed: false },
        { ...base, id: 'rp_b', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: i, y: i === 0 ? 0 : 200 })), closed: false },
        { ...base, id: 'rp_end', type: 'point', position: pt(10, 0.0005) },
      ];
      d.constraints = [
        { id: 'rp_c', category: 'geometric', kind: 'coincident', entityIds: ['rp_a', 'rp_b'] },
        { id: 'rp_fb', category: 'geometric', kind: 'fix', entityIds: ['rp_b'] },
        { id: 'rp_fend', category: 'geometric', kind: 'fix', entityIds: ['rp_end'] },
      ];
      return d;
    };
    const reachPolyDoc = mkReachPolyDoc(5000);
    const rpInfer = (d: CadDocument) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 0.0005),
        snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'rp_end', pointIndex: 0 },
        startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'rp_a', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
    // Cold: every run gets a fresh copy, so each one builds the KD-tree and cache from scratch.
    const rpColdTiming = runOnce(
      () => freshDoc(reachPolyDoc),
      (d) => ({ d, prev: rpInfer(d) }),
    );
    const rpPrev1 = rpColdTiming.result.prev;
    expect(rpPrev1.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    // The KD-tree search grows near-linearly with the vertices (a pairwise search would grow with their square).
    expectGrowthUnder('#75 reachable unindexed n-vertex coincident, cold', [1250, 5000], mkReachPolyDoc, rpInfer);
    // Second pointer move hits the WeakMap cache. (Warm on purpose: the copy the last cold run filled.)
    const rpWarmDoc = rpColdTiming.result.d;
    const rpPrev2 = rpInfer(rpWarmDoc);
    expect(rpPrev2.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    expectWarmCheaperThanCold('#75 reachable unindexed 5,000-vertex coincident, warm vs cold', () => rpInfer(rpWarmDoc), {
      prepare: () => freshDoc(reachPolyDoc),
      measure: rpInfer,
    });

    // 76. Round 23: 5,000-vertex explicitly indexed coincident chain runs in O(V) (<80ms, was 1.36s)!
    // `links` coincident pairs over 2 x `links` vertices per polyline; the test's own size is 5,000.
    const mkIdxChainDoc = (links: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      const icVertsA = Array.from({ length: links * 2 }, (_, i) => (i % 2 === 0 ? { x: 0, y: 0 } : { x: 50 + i, y: 50 }));
      const icVertsB = Array.from({ length: links * 2 }, (_, i) => (i % 2 === 0 ? { x: 0, y: 0 } : { x: 50 + i, y: -50 }));
      d.entities = [
        { ...base, id: 'ic_a', type: 'polyline', vertices: icVertsA, closed: false },
        { ...base, id: 'ic_b', type: 'polyline', vertices: icVertsB, closed: false },
        { ...base, id: 'ic_end', type: 'point', position: pt(10, 0.0005) },
      ];
      const icCons: ParametricConstraint[] = [];
      for (let k = 0; k < links; k++) {
        icCons.push({
          id: `ic_ab_${k}`,
          category: 'geometric',
          kind: 'coincident',
          entityIds: ['ic_a', 'ic_b'],
          pointIndices: [k * 2, k * 2],
        });
        if (k + 1 < links) {
          icCons.push({
            id: `ic_ba_${k}`,
            category: 'geometric',
            kind: 'coincident',
            entityIds: ['ic_b', 'ic_a'],
            pointIndices: [k * 2, (k + 1) * 2],
          });
        }
      }
      icCons.push({ id: 'ic_fend', category: 'geometric', kind: 'fix', entityIds: ['ic_end'] });
      d.constraints = icCons;
      return d;
    };
    const icInfer = (d: CadDocument) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 0.0005),
        snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'ic_end', pointIndex: 0 },
        startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'ic_a', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
    // Sizes 2,500 and 10,000 links: at 1,250 the small run takes ~2 ms and its timer noise dominated the ratio.
    expectGrowthUnder('#76 indexed coincident chain, cold preview', [2500, 10000], mkIdxChainDoc, icInfer, 12);
    const icTiming = runOnce(() => mkIdxChainDoc(5000), icInfer);
    const icPrev = icTiming.result;
    expect(icPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 77. Round 23: Single-axis Y locking through a horizontal line pinned at its left endpoint suppresses false Horizontal preview (while keeping Vertical free)!
    const axisLockDoc = createBlankDocument();
    axisLockDoc.settings.inferConstraints = true;
    axisLockDoc.entities = [
      { ...base, id: 'al_p0', type: 'point', position: pt(-10, 0) },
      mkLine('al_ln', -10, 0, 0, 0),
      { ...base, id: 'al_ph', type: 'point', position: pt(10, 0.0005) },
      { ...base, id: 'al_pv', type: 'point', position: pt(0.0005, 10) },
    ];
    axisLockDoc.constraints = [
      { id: 'al_f0', category: 'geometric', kind: 'fix', entityIds: ['al_p0'] },
      { id: 'al_fh', category: 'geometric', kind: 'fix', entityIds: ['al_ph'] },
      { id: 'al_fv', category: 'geometric', kind: 'fix', entityIds: ['al_pv'] },
      { id: 'al_c0', category: 'geometric', kind: 'coincident', entityIds: ['al_p0', 'al_ln'], pointIndices: [0, 0] },
      { id: 'al_h', category: 'geometric', kind: 'horizontal', entityIds: ['al_ln'] },
    ];
    const axisHPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'al_ph', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'al_ln', pointIndex: 1 },
      doc: axisLockDoc,
      zoom: 2,
    });
    expect(axisHPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    // Vertical from al_ln#1 (free X!) to al_pv (0.0005, 10) IS satisfiable, so Vertical MUST preview!
    const axisVPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0.0005, 10),
      snap: { kind: 'node', point: pt(0.0005, 10), label: 'Node', guides: [], entityId: 'al_pv', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'al_ln', pointIndex: 1 },
      doc: axisLockDoc,
      zoom: 2,
    });
    expect(axisVPrev.inferred.some((p) => p.kind === 'vertical')).toBe(true);
  });

  it('Round 24 regressions: 2D KD-tree closestIndices (vertical/parallel/tie-break), verticalDist axis lock, solver-tolerance boundary, and post-magnetization parity', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };
    const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
      ...base,
      id,
      type: 'line',
      p1: pt(x1, y1),
      p2: pt(x2, y2),
    });

    // 78. Round 24: 2D KD-tree in closestIndices stays fast (<60ms) on vertical collinear AND parallel-Y 5,000-vertex polylines, including repeated solveConstraints calls!
    const mkVertPair = (n: number): [PolylineEntity, PolylineEntity] => [
      { ...base, id: 'vp_a', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: 0, y: i })), closed: false },
      {
        ...base,
        id: 'vp_b',
        type: 'polyline',
        vertices: Array.from({ length: n }, (_, i) => ({ x: 0, y: i === 0 ? 0 : 2 * n + i })),
        closed: false,
      },
    ];
    const [vertPolyA, vertPolyB] = mkVertPair(5000);
    // resolveCoincidentPointIndices is uncached (solver.ts closestIndices), so repeat runs redo the full search.
    const vertTiming = runOnce(sameInput, () => resolveCoincidentPointIndices(vertPolyA, vertPolyB));
    expect(vertTiming.result).toEqual([0, 0]);
    // A KD-tree grows near-linearly; the brute-force pair search it replaced grows with the square of the vertices.
    expectGrowthUnder('#78 KD-tree vertical collinear n-vertex polylines', [1250, 5000], mkVertPair, ([a, b]) =>
      resolveCoincidentPointIndices(a, b),
    );

    // Parallel horizontal polylines separated by 100 in Y with identical X samples
    const mkParPair = (n: number): [PolylineEntity, PolylineEntity] => [
      { ...base, id: 'pp_a', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: i, y: 0 })), closed: false },
      { ...base, id: 'pp_b', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => ({ x: i, y: 100 })), closed: false },
    ];
    const [parPolyA, parPolyB] = mkParPair(5000);
    const parTiming = runOnce(sameInput, () => resolveCoincidentPointIndices(parPolyA, parPolyB));
    expect(parTiming.result).toEqual([0, 0]);
    expectGrowthUnder('#78 KD-tree parallel-Y n-vertex polylines', [1250, 5000], mkParPair, ([a, b]) =>
      resolveCoincidentPointIndices(a, b),
    );

    // Repeated grip-preview solver path on vertical 5,000-vertex polylines with unindexed coincident
    const mkVertGripDoc = (n: number) => {
      const d = createBlankDocument();
      d.entities = mkVertPair(n);
      d.constraints = [
        { id: 'vg_c', category: 'geometric', kind: 'coincident', entityIds: ['vp_a', 'vp_b'] },
        { id: 'vg_f', category: 'geometric', kind: 'fix', entityIds: ['vp_b'] },
      ];
      return d;
    };
    const solveThreeTimes = (d: CadDocument) => {
      for (let k = 0; k < 3; k++) {
        const res = solveConstraints(d, 0, 1e-6, { skipAssociativeSync: true });
        expect(res.converged).toBe(true);
      }
    };
    runOnce(() => mkVertGripDoc(5000), solveThreeTimes);
    expectGrowthUnder('#78 3 x solveConstraints on vertical n-vertex polylines', [1250, 5000], mkVertGripDoc, solveThreeTimes);

    // 79. Round 24: Exact (i, j) index-order tie-breaking parity across the 4,096-pair KD-tree threshold!
    const mkTiePair = (n: number) => {
      const a: PolylineEntity = {
        ...base,
        id: `tie_a_${n}`,
        type: 'polyline',
        vertices: [{ x: 0, y: 0 }, ...Array.from({ length: n - 1 }, (_, k) => ({ x: 1000 + k, y: 1000 }))],
        closed: false,
      };
      // j=0 at (-1,0) and j=1 at (1,0) are equidistant from (0,0); brute force MUST pick [0, 0]
      const b: PolylineEntity = {
        ...base,
        id: `tie_b_${n}`,
        type: 'polyline',
        vertices: [
          { x: -1, y: 0 },
          { x: 1, y: 0 },
          ...Array.from({ length: n - 2 }, (_, k) => ({ x: 2000 + k, y: 2000 })),
        ],
        closed: false,
      };
      return [a, b] as const;
    };
    const [tieA64, tieB64] = mkTiePair(64);
    const [tieA65, tieB65] = mkTiePair(65);
    expect(resolveCoincidentPointIndices(tieA64, tieB64)).toEqual([0, 0]);
    expect(resolveCoincidentPointIndices(tieA65, tieB65)).toEqual([0, 0]);

    // Also verify j=3 at (-1,0) vs j=5 at (1,0) with >4096 pairs picks j=3 (lowest index)
    const tieA100: PolylineEntity = {
      ...base,
      id: 'tie_a100',
      type: 'polyline',
      vertices: [{ x: 0, y: 0 }, ...Array.from({ length: 99 }, (_, k) => ({ x: 5000 + k, y: 5000 }))],
      closed: false,
    };
    const tieB100: PolylineEntity = {
      ...base,
      id: 'tie_b100',
      type: 'polyline',
      vertices: Array.from({ length: 100 }, (_, k) =>
        k === 3 ? { x: -1, y: 0 } : k === 5 ? { x: 1, y: 0 } : { x: 8000 + k, y: 8000 },
      ),
      closed: false,
    };
    expect(resolveCoincidentPointIndices(tieA100, tieB100)).toEqual([0, 3]);

    // 80. Round 24: verticalDist/horizontalDist single-axis locking + exact solver-tolerance boundary (1.5e-6 vs 2.5e-6) parity!
    const vdDoc = createBlankDocument();
    vdDoc.settings.inferConstraints = true;
    vdDoc.entities = [
      { ...base, id: 'vd_p0', type: 'point', position: pt(0, -1) },
      mkLine('vd_ln', 0, -1, 0, 0),
      { ...base, id: 'vd_end', type: 'point', position: pt(10, 0.0005) },
    ];
    vdDoc.constraints = [
      { id: 'vd_f0', category: 'geometric', kind: 'fix', entityIds: ['vd_p0'] },
      { id: 'vd_fend', category: 'geometric', kind: 'fix', entityIds: ['vd_end'] },
      { id: 'vd_c0', category: 'geometric', kind: 'coincident', entityIds: ['vd_p0', 'vd_ln'], pointIndices: [0, 0] },
      { id: 'vd_vdist', category: 'dimensional', kind: 'verticalDist', entityIds: ['vd_ln'], targetValue: 1 },
    ];
    const vdPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0.0005),
      snap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'vd_end', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'vd_ln', pointIndex: 1 },
      doc: vdDoc,
      zoom: 2,
    });
    expect(vdPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    const vdNewLine = mkLine('vd_new', 0, 0, 10, 0.0005);
    const vdCommit = createInferredConstraintsForNewEntity(
      { ...vdDoc, entities: [...vdDoc.entities, vdNewLine] },
      vdNewLine,
      {
        startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'vd_ln', pointIndex: 1 },
        endSnap: { kind: 'node', point: pt(10, 0.0005), label: 'Node', guides: [], entityId: 'vd_end', pointIndex: 0 },
      },
    );
    expect(vdCommit.some((c) => c.kind === 'horizontal')).toBe(false);

    // Exact solver-tolerance boundary: 1.5e-6 Y separation between two fixed points -> BOTH preview AND commit keep Horizontal;
    // 2.5e-6 Y separation -> BOTH preview AND commit drop Horizontal!
    const testBoundary = (dy: number, expectedHorizontal: boolean) => {
      const bDoc = createBlankDocument();
      bDoc.settings.inferConstraints = true;
      bDoc.entities = [
        { ...base, id: 'b_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'b_p1', type: 'point', position: pt(10, dy) },
      ];
      bDoc.constraints = [
        { id: 'b_f0', category: 'geometric', kind: 'fix', entityIds: ['b_p0'] },
        { id: 'b_f1', category: 'geometric', kind: 'fix', entityIds: ['b_p1'] },
      ];
      const bPrev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, dy),
        snap: { kind: 'node', point: pt(10, dy), label: 'Node', guides: [], entityId: 'b_p1', pointIndex: 0 },
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'b_p0', pointIndex: 0 },
        doc: bDoc,
        zoom: 2,
      });
      const bLine = mkLine('b_ln', 0, 0, 10, dy);
      const bCommit = createInferredConstraintsForNewEntity(
        { ...bDoc, entities: [...bDoc.entities, bLine] },
        bLine,
        {
          startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'b_p0', pointIndex: 0 },
          endSnap: { kind: 'node', point: pt(10, dy), label: 'Node', guides: [], entityId: 'b_p1', pointIndex: 0 },
        },
      );
      expect(bPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(expectedHorizontal);
      expect(bCommit.some((c) => c.kind === 'horizontal')).toBe(expectedHorizontal);
    };
    testBoundary(1.5e-6, true);
    testBoundary(2.5e-6, false);

    // 81. Round 24: Post-magnetization fixed-anchor H/V conflict suppression (preview matches commit with snap=null)!
    const postMagDoc = createBlankDocument();
    postMagDoc.settings.inferConstraints = true;
    postMagDoc.entities = [
      { ...base, id: 'pm_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'pm_p1', type: 'point', position: pt(100, 0.0005) },
    ];
    postMagDoc.constraints = [
      { id: 'pm_f0', category: 'geometric', kind: 'fix', entityIds: ['pm_p0'] },
      { id: 'pm_f1', category: 'geometric', kind: 'fix', entityIds: ['pm_p1'] },
    ];
    const pmPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(100, 1.0),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pm_p0', pointIndex: 0 },
      doc: postMagDoc,
      zoom: 2,
    });
    const pmLine = mkLine('pm_ln', 0, 0, pmPrev.point.x, pmPrev.point.y);
    const pmCommit = createInferredConstraintsForNewEntity(
      { ...postMagDoc, entities: [...postMagDoc.entities, pmLine] },
      pmLine,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pm_p0', pointIndex: 0 },
        endSnap: null,
      },
    );
    expect(pmPrev.inferred.map((p) => p.kind)).toEqual(pmCommit.map((c) => c.kind));

    // 82. Round 25: Post-magnetization parity when raw cursor is within COMMIT_ANGLE_TOL_SIN (Claude P1: (100, 0.05), (100, 0.002))
    for (const cy of [0.002, 0.01, 0.05, 0.3, 1.0]) {
      const prev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(100, cy),
        snap: null,
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pm_p0', pointIndex: 0 },
        doc: postMagDoc,
        zoom: 2,
      });
      const ln = mkLine(`pm_ln_${cy}`, 0, 0, prev.point.x, prev.point.y);
      const committed = createInferredConstraintsForNewEntity(
        { ...postMagDoc, entities: [...postMagDoc.entities, ln] },
        ln,
        {
          startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pm_p0', pointIndex: 0 },
          endSnap: null,
        },
      );
      expect(prev.inferred.map((p) => p.kind).sort()).toEqual(committed.map((c) => c.kind).sort());
    }

    // 83. Round 25: Free pre-magnetization point near a conflicting fixed post-magnetization anchor (GPT P1-1 & Gemini P2-2)
    for (const [freeY, cursorY] of [
      [0.2, 0.2],
      [0.0012, 0.0014],
    ] as const) {
      const freeNearFixDoc = createBlankDocument();
      freeNearFixDoc.settings.inferConstraints = true;
      freeNearFixDoc.entities = [
        { ...base, id: 'fnf_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'fnf_pfix', type: 'point', position: pt(10, 0.0004) },
        { ...base, id: 'fnf_pfree', type: 'point', position: pt(10, freeY) },
      ];
      freeNearFixDoc.constraints = [
        { id: 'fnf_f0', category: 'geometric', kind: 'fix', entityIds: ['fnf_p0'] },
        { id: 'fnf_ffix', category: 'geometric', kind: 'fix', entityIds: ['fnf_pfix'] },
      ];
      const prev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, cursorY),
        snap: null,
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'fnf_p0', pointIndex: 0 },
        doc: freeNearFixDoc,
        zoom: 2,
      });
      const ln = mkLine(`fnf_ln_${freeY}`, 0, 0, prev.point.x, prev.point.y);
      const committed = createInferredConstraintsForNewEntity(
        { ...freeNearFixDoc, entities: [...freeNearFixDoc.entities, ln] },
        ln,
        {
          startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'fnf_p0', pointIndex: 0 },
          endSnap: null,
        },
      );
      expect(prev.inferred.map((p) => p.kind).sort()).toEqual(committed.map((c) => c.kind).sort());
      // Must never accidentally magnetize onto the conflicting fixed point `fnf_pfix`!
      expect(prev.inferred.some((p) => p.targetEntityId === 'fnf_pfix')).toBe(false);
      expect(committed.some((c) => c.entityIds.includes('fnf_pfix'))).toBe(false);
    }

    // 84. Round 25: 25-constraint horizontal chain at delta=2.5e-6 keeps Horizontal in BOTH preview AND commit (GPT P2)
    const chain25Doc = createBlankDocument();
    chain25Doc.settings.inferConstraints = true;
    const c25Pts: CadEntity[] = Array.from({ length: 24 }, (_, k) => ({
      ...base,
      id: `c25_p${k}`,
      type: 'point' as const,
      position: pt(-k, 0),
    }));
    c25Pts.push({ ...base, id: 'c25_end', type: 'point', position: pt(10, 2.5e-6) });
    chain25Doc.entities = c25Pts;
    const c25Cons: ParametricConstraint[] = [];
    for (let k = 0; k < 23; k++) {
      c25Cons.push({
        id: `c25_h${k}`,
        category: 'geometric',
        kind: 'horizontal',
        entityIds: [`c25_p${k}`, `c25_p${k + 1}`],
      });
    }
    c25Cons.push({ id: 'c25_ffar', category: 'geometric', kind: 'fix', entityIds: ['c25_p23'] });
    c25Cons.push({ id: 'c25_fend', category: 'geometric', kind: 'fix', entityIds: ['c25_end'] });
    chain25Doc.constraints = c25Cons;
    const c25Prev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 2.5e-6),
      snap: { kind: 'node', point: pt(10, 2.5e-6), label: 'Node', guides: [], entityId: 'c25_end', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c25_p0', pointIndex: 0 },
      doc: chain25Doc,
      zoom: 2,
    });
    const c25Line = mkLine('c25_ln', 0, 0, 10, 2.5e-6);
    const c25Commit = createInferredConstraintsForNewEntity(
      { ...chain25Doc, entities: [...chain25Doc.entities, c25Line] },
      c25Line,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c25_p0', pointIndex: 0 },
        endSnap: { kind: 'node', point: pt(10, 2.5e-6), label: 'Node', guides: [], entityId: 'c25_end', pointIndex: 0 },
      },
    );
    expect(c25Commit.some((c) => c.kind === 'horizontal')).toBe(true);
    expect(c25Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 85. Round 25: Dual-tree + bounding-ball closestIndices defeats quadratic scaling on concentric rings (r=1e-8 vs r=1, 5,000 & 10,000 vertices) + NaN-vertex fallback!
    const mkRing = (id: string, count: number, r: number): PolylineEntity => ({
      ...base,
      id,
      type: 'polyline',
      vertices: Array.from({ length: count }, (_, k) => {
        const a = (2 * Math.PI * k) / count;
        return { x: r * Math.cos(a), y: r * Math.sin(a) };
      }),
      closed: false,
    });
    const ringInner5k = mkRing('ring_in_5k', 5000, 1e-8);
    const ringOuter5k = mkRing('ring_out_5k', 5000, 1);
    const mkRingPair = (n: number) => [mkRing('ring_in', n, 1e-8), mkRing('ring_out', n, 1)] as const;
    // resolveCoincidentPointIndices is uncached (solver.ts closestIndices), so repeat runs redo the full search.
    const ringTiming = runOnce(sameInput, () => resolveCoincidentPointIndices(ringInner5k, ringOuter5k));
    const ringPair5k = ringTiming.result;
    // On this adversarial input the dual tree itself grows about n^1.5-1.7 (ratio 9-12 for 4x the vertices), too
    // close to quadratic (16) to tell apart at 4x, and 16x apart still left too little room under load (108-151
    // against a limit of 147, 24/12). The sizes are therefore 64x apart: measured 400-790, the brute-force pair
    // search (n^2) gives 4,096, and the limit is 64^1.8 (about 1,780), a factor 2.3 from both.
    expectGrowthUnder('#85 dual-tree closestIndices on concentric n-vertex rings', RING_SIZES, mkRingPair, ([a, b]) =>
      resolveCoincidentPointIndices(a, b),
    RING_LIMIT);
    // Exact IEEE-754 minimum pair lies at matching angle (k_in === k_out) with distance <= (1 - 1e-8)
    expect(ringPair5k[0]).toBe(ringPair5k[1]);
    expect(dist(ringInner5k.vertices[ringPair5k[0]], ringOuter5k.vertices[ringPair5k[1]])).toBeLessThanOrEqual(
      dist(ringInner5k.vertices[0], ringOuter5k.vertices[0]),
    );
    // Exact brute-force parity check on a 200-vertex concentric ring pair (> 4,096 pairs so dual-tree runs!)
    const ringInner200 = mkRing('ring_in_200', 200, 1e-8);
    const ringOuter200 = mkRing('ring_out_200', 200, 1);
    let bfBest = Infinity;
    let bfPair: [number, number] = [0, 0];
    for (let i = 0; i < 200; i++) {
      const p = ringInner200.vertices[i];
      for (let j = 0; j < 200; j++) {
        const q = ringOuter200.vertices[j];
        const d = dist(p, q);
        if (d < bfBest) {
          bfBest = d;
          bfPair = [i, j];
        }
      }
    }
    expect(resolveCoincidentPointIndices(ringInner200, ringOuter200)).toEqual(bfPair);

    const mkRingDoc = (n: number) => {
      const d = createBlankDocument();
      d.entities = [mkRing('ring_in_10k', n, 1e-8), mkRing('ring_out_10k', n, 1)];
      d.constraints = [
        { id: 'r10_c', category: 'geometric', kind: 'coincident', entityIds: ['ring_in_10k', 'ring_out_10k'] },
        { id: 'r10_f', category: 'geometric', kind: 'fix', entityIds: ['ring_out_10k'] },
      ];
      return d;
    };
    const solveRings = (d: CadDocument) => solveConstraints(d, 2, 1e-6, { skipAssociativeSync: true });
    const ringSolve = runOnce(() => mkRingDoc(10000), solveRings).result;
    // Same dual-tree search inside the solver, so the same 64x sizes and limit.
    expectGrowthUnder('#85 solveConstraints on concentric n-vertex rings', RING_SIZES, mkRingDoc, solveRings, RING_LIMIT);
    expect(Number.isFinite(ringSolve.maxError)).toBe(true);

    // NaN vertex fallback safety (never corrupts bounding-box leaf compression)
    const nanPoly: PolylineEntity = {
      ...base,
      id: 'nan_p',
      type: 'polyline',
      vertices: [
        { x: Number.NaN, y: Number.NaN },
        ...Array.from({ length: 69 }, () => ({ x: 5, y: 5 })),
      ],
      closed: false,
    };
    expect(resolveCoincidentPointIndices(nanPoly, nanPoly)).toEqual([1, 2]);
  });

  it('Round 26 regressions: PLINE pending-anchor propagation, hover-parallel post-magnetization, 301-constraint chain parity, hypot/subnormal ties, and 25k-vertex warm hover speed', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };
    const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
      ...base,
      id,
      type: 'line',
      p1: pt(x1, y1),
      p2: pt(x2, y2),
    });

    // 86. Round 26: PLINE pending horizontal segment propagates fixed anchor from v0 to segment 1 (GPT P1)!
    const plineDoc = createBlankDocument();
    plineDoc.settings.inferConstraints = true;
    plineDoc.entities = [
      { ...base, id: 'pl_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'pl_p2', type: 'point', position: pt(20, 0.0005) },
    ];
    plineDoc.constraints = [
      { id: 'pl_f0', category: 'geometric', kind: 'fix', entityIds: ['pl_p0'] },
      { id: 'pl_f2', category: 'geometric', kind: 'fix', entityIds: ['pl_p2'] },
    ];
    const plPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 1,
      commandPoints: [pt(0, 0), pt(10, 0)],
      polyVerts: [pt(0, 0), pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0.2),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pl_p0', pointIndex: 0 },
      doc: plineDoc,
      zoom: 2,
    });
    // Must NOT magnetize onto (20, 0) and show phantom Horizontal + Coincident!
    expect(plPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);
    expect(plPrev.inferred.some((p) => p.targetEntityId === 'pl_p2')).toBe(false);
    const plEnt: PolylineEntity = {
      ...base,
      id: 'pl_new',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), plPrev.point],
      closed: false,
    };
    const plCommit = createInferredConstraintsForNewEntity(
      { ...plineDoc, entities: [...plineDoc.entities, plEnt] },
      plEnt,
      { startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pl_p0', pointIndex: 0 } },
    );
    expect(plCommit.some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 1)).toBe(false);
    expect(plCommit.some((c) => c.kind === 'coincident' && c.entityIds.includes('pl_p2'))).toBe(false);

    // 87. Round 26: LINE hover-parallel does not magnetize onto a conflicting fixed anchor (GPT P2 #1)!
    const hpDoc = createBlankDocument();
    hpDoc.settings.inferConstraints = true;
    const ref45 = mkLine('hp_ref45', -10, -10, -5, -5);
    hpDoc.entities = [
      { ...base, id: 'hp_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'hp_p1', type: 'point', position: pt(10, 10.0005) },
      ref45,
    ];
    hpDoc.constraints = [
      { id: 'hp_f0', category: 'geometric', kind: 'fix', entityIds: ['hp_p0'] },
      { id: 'hp_f1', category: 'geometric', kind: 'fix', entityIds: ['hp_p1'] },
      { id: 'hp_fref', category: 'geometric', kind: 'fix', entityIds: ['hp_ref45'] },
    ];
    const hpPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10.03, 9.97),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'hp_p0', pointIndex: 0 },
      hoveredLine: ref45,
      doc: hpDoc,
      zoom: 2,
    });
    expect(hpPrev.inferred.some((p) => p.kind === 'parallel')).toBe(false);
    expect(hpPrev.inferred.some((p) => p.targetEntityId === 'hp_p1')).toBe(false);
    const hpLine = mkLine('hp_new', 0, 0, hpPrev.point.x, hpPrev.point.y);
    const hpCommit = createInferredConstraintsForNewEntity(
      { ...hpDoc, entities: [...hpDoc.entities, hpLine] },
      hpLine,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'hp_p0', pointIndex: 0 },
        endSnap: null,
        inferredPreviews: hpPrev.inferred,
      },
    );
    expect(hpPrev.inferred.map((p) => p.kind).sort()).toEqual(hpCommit.map((c) => c.kind).sort());

    // 88. Round 26: 301-constraint horizontal chain at delta=2.5e-6 and 5e-6 matches commit in BOTH preview & commit (GPT P2 #2 & Claude P2-1)!
    for (const dy of [2.5e-6, 5e-6]) {
      const c301Doc = createBlankDocument();
      c301Doc.settings.inferConstraints = true;
      const pts301: CadEntity[] = Array.from({ length: 300 }, (_, k) => ({
        ...base,
        id: `c301_p${k}`,
        type: 'point' as const,
        position: pt(-k, 0),
      }));
      pts301.push({ ...base, id: 'c301_end', type: 'point', position: pt(10, dy) });
      c301Doc.entities = pts301;
      const cons301: ParametricConstraint[] = [];
      for (let k = 0; k < 299; k++) {
        cons301.push({
          id: `c301_h${k}`,
          category: 'geometric',
          kind: 'horizontal',
          entityIds: [`c301_p${k}`, `c301_p${k + 1}`],
        });
      }
      cons301.push({ id: 'c301_ffar', category: 'geometric', kind: 'fix', entityIds: ['c301_p299'] });
      cons301.push({ id: 'c301_fend', category: 'geometric', kind: 'fix', entityIds: ['c301_end'] });
      c301Doc.constraints = cons301;
      const prev301 = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, dy),
        snap: { kind: 'node', point: pt(10, dy), label: 'Node', guides: [], entityId: 'c301_end', pointIndex: 0 },
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c301_p0', pointIndex: 0 },
        doc: c301Doc,
        zoom: 2,
      });
      const ln301 = mkLine(`c301_ln_${dy}`, 0, 0, 10, dy);
      const commit301 = createInferredConstraintsForNewEntity(
        { ...c301Doc, entities: [...c301Doc.entities, ln301] },
        ln301,
        {
          startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c301_p0', pointIndex: 0 },
          endSnap: { kind: 'node', point: pt(10, dy), label: 'Node', guides: [], entityId: 'c301_end', pointIndex: 0 },
        },
      );
      expect(commit301.some((c) => c.kind === 'horizontal')).toBe(true);
      expect(prev301.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    }

    // 89. Round 26: Exact legacy Math.hypot tie-break ((1,0) vs (0.5, sqrt(0.75)) -> vertex 0) AND subnormal 1.5e-162 parity (GPT P2 #3 & Gemini P2-1)!
    const originPt: CadEntity = { ...base, id: 'hy_o', type: 'point', position: pt(0, 0) };
    const tiePoly: PolylineEntity = {
      ...base,
      id: 'hy_p',
      type: 'polyline',
      vertices: [
        { x: 1, y: 0 },
        { x: 0.5, y: Math.sqrt(0.75) },
      ],
      closed: false,
    };
    expect(resolveCoincidentPointIndices(originPt, tiePoly)).toEqual([0, 0]);

    const subA: PolylineEntity = {
      ...base,
      id: 'sub_a',
      type: 'polyline',
      vertices: Array.from({ length: 65 }, (_, k) =>
        k < 32 ? { x: 0, y: 0 } : { x: 1.5e-162, y: 1.5e-162 },
      ),
      closed: false,
    };
    const subB: PolylineEntity = {
      ...base,
      id: 'sub_b',
      type: 'polyline',
      vertices: Array.from({ length: 65 }, () => ({ x: 1.5e-162, y: 1.5e-162 })),
      closed: false,
    };
    expect(resolveCoincidentPointIndices(subA, subB)).toEqual([32, 0]);

    // 90. Round 26: Warm hover on two fixed 25,000-vertex polylines at delta=5e-5 stays < 5ms (GPT P2 #4)!
    const big25Doc = createBlankDocument();
    big25Doc.settings.inferConstraints = true;
    const v25A = Array.from({ length: 25000 }, (_, k) => ({ x: k, y: k === 0 ? 0 : 100 }));
    const v25B = Array.from({ length: 25000 }, (_, k) => ({ x: k, y: k === 0 ? 0 : 200 }));
    big25Doc.entities = [
      { ...base, id: 'b25_a', type: 'polyline', vertices: v25A, closed: false },
      { ...base, id: 'b25_b', type: 'polyline', vertices: v25B, closed: false },
      { ...base, id: 'b25_end', type: 'point', position: pt(10, 5e-5) },
    ];
    big25Doc.constraints = [
      { id: 'b25_c', category: 'geometric', kind: 'coincident', entityIds: ['b25_a', 'b25_b'] },
      { id: 'b25_fa', category: 'geometric', kind: 'fix', entityIds: ['b25_a'] },
      { id: 'b25_fb', category: 'geometric', kind: 'fix', entityIds: ['b25_b'] },
      { id: 'b25_fend', category: 'geometric', kind: 'fix', entityIds: ['b25_end'] },
    ];
    const hover25 = (d: CadDocument) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 5e-5),
        snap: { kind: 'node', point: pt(10, 5e-5), label: 'Node', guides: [], entityId: 'b25_end', pointIndex: 0 },
        startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'b25_a', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
    // Cold call warms graph cache
    hover25(big25Doc);
    for (let k = 0; k < 5; k++) expect(hover25(big25Doc).inferred.some((x) => x.kind === 'horizontal')).toBe(false);
    // Warm calls reuse the graph cache (120 FPS budget), so they cost a fraction of a cold call on a fresh copy.
    expectWarmCheaperThanCold('#90 hover on two fixed 25,000-vertex polylines, warm vs cold', () => hover25(big25Doc), {
      prepare: () => freshDoc(big25Doc),
      measure: hover25,
    });
  });

  it('Round 27 regressions: PLINE Ctrl-suppressed anchor walk, polyline edge-index perp guard, 513-pt chain probe, 100k-vertex warm hover, and Number.MIN_VALUE subnormal tie', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };
    const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
      ...base,
      id,
      type: 'line',
      p1: pt(x1, y1),
      p2: pt(x2, y2),
    });

    // 91. Round 27: PLINE backward anchor walk honors Ctrl-suppressed vertices AND segments (Claude P2, Gemini P2 #2, GPT P1 #1)!
    const supDoc = createBlankDocument();
    supDoc.settings.inferConstraints = true;
    supDoc.entities = [
      { ...base, id: 'sup_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'sup_p2', type: 'point', position: pt(20, 0.0005) },
    ];
    supDoc.constraints = [
      { id: 'sup_f0', category: 'geometric', kind: 'fix', entityIds: ['sup_p0'] },
      { id: 'sup_f2', category: 'geometric', kind: 'fix', entityIds: ['sup_p2'] },
    ];
    for (const mode of ['vertex0', 'seg0'] as const) {
      const prev = inferLiveDrawingConstraints({
        commandName: 'PLINE',
        commandStep: 1,
        commandPoints: [pt(0, 0), pt(10, 0)],
        polyVerts: [pt(0, 0), pt(10, 0)],
        basePoint: pt(10, 0),
        cursorWorld: pt(20, 0.0005),
        snap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'sup_p2', pointIndex: 0 },
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'sup_p0', pointIndex: 0 },
        suppressedVertexIndices: mode === 'vertex0' ? [0] : undefined,
        suppressedSegmentIndices: mode === 'seg0' ? [0] : undefined,
        doc: supDoc,
        zoom: 2,
      });
      const pl: PolylineEntity = {
        ...base,
        id: `sup_pl_${mode}`,
        type: 'polyline',
        vertices: [pt(0, 0), pt(10, 0), pt(20, 0.0005)],
        closed: false,
      };
      const commit = createInferredConstraintsForNewEntity(
        { ...supDoc, entities: [...supDoc.entities, pl] },
        pl,
        {
          startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'sup_p0', pointIndex: 0 },
          endSnap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'sup_p2', pointIndex: 0 },
          suppressedVertexIndices: mode === 'vertex0' ? new Set([0]) : undefined,
          suppressedSegmentIndices: mode === 'seg0' ? new Set([0]) : undefined,
        },
      );
      expect(commit.some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 1)).toBe(true);
      expect(prev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    }

    // 92. Round 27: Perpendicular guard checks actual refEdgeIdx (vertices 2 & 3) on polyline AND checks prevA on PLINE self-perp (GPT P1 #2 & Gemini P2 #1)!
    const peDoc = createBlankDocument();
    peDoc.settings.inferConstraints = true;
    const refPoly: PolylineEntity = {
      ...base,
      id: 'pe_poly',
      type: 'polyline',
      vertices: [pt(-20, 0), pt(-10, 0), pt(-5, 5), pt(0, 0)],
      closed: false,
    };
    peDoc.entities = [
      refPoly,
      { ...base, id: 'pe_fa', type: 'point', position: pt(-5, 5) },
      { ...base, id: 'pe_fb', type: 'point', position: pt(0, 0) },
      { ...base, id: 'pe_end', type: 'point', position: pt(10, 10.0005) },
    ];
    peDoc.constraints = [
      { id: 'pe_fix_a', category: 'geometric', kind: 'fix', entityIds: ['pe_fa'] },
      { id: 'pe_fix_b', category: 'geometric', kind: 'fix', entityIds: ['pe_fb'] },
      { id: 'pe_fix_e', category: 'geometric', kind: 'fix', entityIds: ['pe_end'] },
      { id: 'pe_ca', category: 'geometric', kind: 'coincident', entityIds: ['pe_fa', 'pe_poly'], pointIndices: [0, 2] },
      { id: 'pe_cb', category: 'geometric', kind: 'coincident', entityIds: ['pe_fb', 'pe_poly'], pointIndices: [0, 3] },
    ];
    const pePrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10.03, 9.97),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pe_fb', pointIndex: 0 },
      doc: peDoc,
      zoom: 2,
    });
    expect(pePrev.inferred.some((p) => p.kind === 'perpendicular')).toBe(false);
    expect(pePrev.inferred.some((p) => p.targetEntityId === 'pe_end')).toBe(false);
    const peLine = mkLine('pe_new', 0, 0, pePrev.point.x, pePrev.point.y);
    const peCommit = createInferredConstraintsForNewEntity(
      { ...peDoc, entities: [...peDoc.entities, peLine] },
      peLine,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'pe_fb', pointIndex: 0 },
        endSnap: null,
        inferredPreviews: pePrev.inferred,
      },
    );
    expect(pePrev.inferred.map((p) => p.kind).sort()).toEqual(peCommit.map((c) => c.kind).sort());

    // PLINE self-perpendicular with FREE prevA (-5, 5), FIXED prevB (0, 0), FIXED end (10, 10.0005): commit rotates prevA freely -> BOTH preview & commit keep Perpendicular!
    const spDoc = createBlankDocument();
    spDoc.settings.inferConstraints = true;
    spDoc.entities = [
      { ...base, id: 'sp_b', type: 'point', position: pt(0, 0) },
      { ...base, id: 'sp_e', type: 'point', position: pt(10, 10.0005) },
    ];
    spDoc.constraints = [
      { id: 'sp_fb', category: 'geometric', kind: 'fix', entityIds: ['sp_b'] },
      { id: 'sp_fe', category: 'geometric', kind: 'fix', entityIds: ['sp_e'] },
    ];
    const spPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 1,
      commandPoints: [pt(-5, 5), pt(0, 0)],
      polyVerts: [pt(-5, 5), pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 10.0005),
      snap: { kind: 'node', point: pt(10, 10.0005), label: 'Node', guides: [], entityId: 'sp_e', pointIndex: 0 },
      accumulatedPreviews: [
        {
          kind: 'coincident',
          glyph: '●',
          label: 'Coincident',
          anchorWorld: pt(0, 0),
          targetEntityId: 'sp_b',
          targetPointIndex: 0,
          sourcePointIndex: 1,
        },
      ],
      doc: spDoc,
      zoom: 2,
    });
    expect(spPrev.inferred.some((p) => p.kind === 'perpendicular')).toBe(true);

    // 93. Round 27: 513-point / 512-horizontal chain at delta=5e-5 drops Horizontal in BOTH preview & commit (GPT P2 #1)!
    const c513Doc = createBlankDocument();
    c513Doc.settings.inferConstraints = true;
    const pts513: CadEntity[] = Array.from({ length: 513 }, (_, k) => ({
      ...base,
      id: `c513_p${k}`,
      type: 'point' as const,
      position: pt(-k, 0),
    }));
    pts513.push({ ...base, id: 'c513_end', type: 'point', position: pt(10, 5e-5) });
    c513Doc.entities = pts513;
    const cons513: ParametricConstraint[] = [];
    for (let k = 0; k < 512; k++) {
      cons513.push({
        id: `c513_h${k}`,
        category: 'geometric',
        kind: 'horizontal',
        entityIds: [`c513_p${k}`, `c513_p${k + 1}`],
      });
    }
    cons513.push({ id: 'c513_ffar', category: 'geometric', kind: 'fix', entityIds: ['c513_p512'] });
    cons513.push({ id: 'c513_fend', category: 'geometric', kind: 'fix', entityIds: ['c513_end'] });
    c513Doc.constraints = cons513;
    const prev513 = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 5e-5),
      snap: { kind: 'node', point: pt(10, 5e-5), label: 'Node', guides: [], entityId: 'c513_end', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c513_p0', pointIndex: 0 },
      doc: c513Doc,
      zoom: 2,
    });
    const ln513 = mkLine('c513_ln', 0, 0, 10, 5e-5);
    const commit513 = createInferredConstraintsForNewEntity(
      { ...c513Doc, entities: [...c513Doc.entities, ln513] },
      ln513,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c513_p0', pointIndex: 0 },
        endSnap: { kind: 'node', point: pt(10, 5e-5), label: 'Node', guides: [], entityId: 'c513_end', pointIndex: 0 },
      },
    );
    expect(commit513.some((c) => c.kind === 'horizontal')).toBe(false);
    expect(prev513.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 94. Round 27: Warm free-cursor inference on two 100,000-vertex visible polylines stays < 3ms/call (GPT P2 #2; was 32ms median)!
    const hugeDoc = createBlankDocument();
    hugeDoc.settings.inferConstraints = true;
    hugeDoc.entities = [
      {
        ...base,
        id: 'h100_a',
        type: 'polyline',
        vertices: Array.from({ length: 100000 }, (_, k) => ({ x: k * 0.1, y: 100 + (k % 7) })),
        closed: false,
      },
      {
        ...base,
        id: 'h100_b',
        type: 'polyline',
        vertices: Array.from({ length: 100000 }, (_, k) => ({ x: k * 0.1, y: -100 - (k % 7) })),
        closed: false,
      },
    ];
    const freeCursor = (d: CadDocument, k = 0) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(50 + k * 0.1, 0.2),
        snap: null,
        doc: d,
        zoom: 2,
      });
    // Cold call builds cached polyline vertex indices
    freeCursor(hugeDoc);
    for (let k = 0; k < 20; k++) expect(freeCursor(hugeDoc, k).inferred.some((x) => x.kind === 'horizontal')).toBe(true);
    // Warm on purpose: hugeDoc keeps its cached vertex indices, so a move costs a fraction of a cold call on a copy.
    let hugeMove = 0;
    expectWarmCheaperThanCold(
      '#94 free-cursor inference on two 100,000-vertex polylines, warm vs cold',
      () => freeCursor(hugeDoc, hugeMove++ % 20),
      { prepare: () => freshDoc(hugeDoc), measure: (d) => freeCursor(d) },
    );

    // 95. Round 27: True Number.MIN_VALUE subnormal tie-break matches brute-force Math.hypot [0, 0] (GPT P2 #3)!
    const u = Number.MIN_VALUE;
    const minSubA: PolylineEntity = {
      ...base,
      id: 'ms_a',
      type: 'polyline',
      vertices: Array.from({ length: 65 }, () => ({ x: 0, y: 0 })),
      closed: false,
    };
    const minSubB: PolylineEntity = {
      ...base,
      id: 'ms_b',
      type: 'polyline',
      vertices: Array.from({ length: 65 }, (_, k) =>
        k === 24
          ? { x: 5 * u, y: 8 * u }
          : k === 40
            ? { x: 5 * u, y: 0 }
            : k === 53
              ? { x: u, y: 9 * u }
              : { x: u, y: u },
      ),
      closed: false,
    };
    expect(resolveCoincidentPointIndices(minSubA, minSubB)).toEqual([0, 0]);
  });

  it('Round 28 regressions: zero-alloc accumulatedPreviews, 127/128-vertex edge parity, typed PLINE intermediate parity, 2049-pt chain probe, and filleted RECTANG parity', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };
    const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
      ...base,
      id,
      type: 'line',
      p1: pt(x1, y1),
      p2: pt(x2, y2),
    });

    // 96. Round 28: 12 pending PLINE vertices snapped to a 100,000-vertex polyline via accumulatedPreviews stays < 5ms warm (GPT P1; was 23.5ms)!
    const mkRecPolyDoc = (n: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [
        { ...base, id: 'rec_100k', type: 'polyline', vertices: Array.from({ length: n }, (_, k) => ({ x: k * 10, y: 0 })), closed: false },
        { ...base, id: 'rec_end', type: 'point', position: pt(120, 0.0005) },
      ];
      d.constraints = [{ id: 'rec_fe', category: 'geometric', kind: 'fix', entityIds: ['rec_end'] }];
      return d;
    };
    const recPolyDoc = mkRecPolyDoc(100000);
    const pendingVerts = Array.from({ length: 12 }, (_, k) => pt(k * 10, 0));
    const accPrevs = pendingVerts.map((v, k) => ({
      kind: 'coincident' as const,
      glyph: '●',
      label: 'Coincident',
      anchorWorld: v,
      targetEntityId: 'rec_100k',
      targetPointIndex: k,
      sourcePointIndex: k,
    }));
    const plineProbe = (d: CadDocument) =>
      inferLiveDrawingConstraints({
        commandName: 'PLINE',
        commandStep: 12,
        commandPoints: pendingVerts,
        polyVerts: pendingVerts,
        basePoint: pendingVerts[11],
        cursorWorld: pt(120, 0.0005),
        snap: { kind: 'node', point: pt(120, 0.0005), label: 'Node', guides: [], entityId: 'rec_end', pointIndex: 0 },
        accumulatedPreviews: accPrevs,
        doc: d,
        zoom: 2,
      });
    // Warm call
    plineProbe(recPolyDoc);
    for (let k = 0; k < 20; k++) expect(plineProbe(recPolyDoc).inferred.some((x) => x.kind === 'horizontal')).toBe(true);
    // The probe reads only the 12 pending vertices (it scanned all 100,000 vertices before the fix), so its
    // deterministic work count must be a small fraction of a single pass over the 100,000 vertices.
    const recVerts = (recPolyDoc.entities[0] as PolylineEntity).vertices;
    const probeCounter: WorkCounter = { reads: 0, math: 0, extra: 0 };
    const trackedRecDoc = instrumentWorkInput(freshDoc(recPolyDoc), probeCounter);
    // Warm caches once on the instrumented doc
    plineProbe(trackedRecDoc);
    const probeWork = runCountedWork(probeCounter, () => plineProbe(trackedRecDoc));
    const probeRatio = probeWork.total / recVerts.length;
    console.info(
      `[work] #96 warm PLINE probe with 12 previews vs one read of ${recVerts.length} vertices ` +
        `work(probe)=${probeWork.total} (r=${probeWork.reads},m=${probeWork.math}) ratio=${probeRatio.toFixed(4)} limit=0.5`,
    );
    expect(probeRatio).toBeLessThan(0.5);

    // 97. Round 28: Duplicate-(0,0) reference polyline behaves identically at 127 and 128 vertices in findConnectedAngledEdge (Claude P2-2 & GPT P2 #2)!
    for (const vertCount of [127, 128]) {
      const edgeDoc = createBlankDocument();
      edgeDoc.settings.inferConstraints = true;
      const headVerts = [pt(-10, 0), pt(0, 0), pt(-5, 0), pt(-5, 5), pt(0, 0), pt(5, 0)];
      const padVerts = Array.from({ length: vertCount - headVerts.length }, (_, k) => pt(1000 + k, 1000));
      edgeDoc.entities = [
        { ...base, id: `ed_${vertCount}`, type: 'polyline', vertices: [...headVerts, ...padVerts], closed: false },
      ];
      const prev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 10),
        snap: null,
        doc: edgeDoc,
        zoom: 2,
      });
      const perpPrev = prev.inferred.find((p) => p.kind === 'perpendicular');
      expect(perpPrev?.targetEntityId).toBe(`ed_${vertCount}`);
      expect(perpPrev?.targetPointIndex).toBe(3);
    }

    // 98. Round 28: Typed intermediate PLINE vertex (no accumulatedPreviews) keeps Horizontal in straight AND arc preview + commit (Claude P2-1, GPT P2 #3, Gemini P2-1)!
    const typedDoc = createBlankDocument();
    typedDoc.settings.inferConstraints = true;
    typedDoc.entities = [
      { ...base, id: 'tp_a', type: 'point', position: pt(10, 0) },
      { ...base, id: 'tp_b', type: 'point', position: pt(20, 0.0005) },
    ];
    typedDoc.constraints = [
      { id: 'tp_fa', category: 'geometric', kind: 'fix', entityIds: ['tp_a'] },
      { id: 'tp_fb', category: 'geometric', kind: 'fix', entityIds: ['tp_b'] },
    ];
    const tpStraightPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'line',
      commandPoints: [pt(0, 5), pt(10, 0)],
      polyVerts: [pt(0, 5), pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0.0005),
      snap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'tp_b', pointIndex: 0 },
      doc: typedDoc,
      zoom: 2,
    });
    expect(tpStraightPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    const tpArcPrev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandMode: 'arc',
      commandPoints: [pt(0, -0.0005), pt(10, 0)],
      polyVerts: [pt(0, -0.0005), pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0.0005),
      snap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'tp_b', pointIndex: 0 },
      doc: typedDoc,
      zoom: 2,
    });
    expect(tpArcPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    const tpPl: PolylineEntity = {
      ...base,
      id: 'tp_pl',
      type: 'polyline',
      vertices: [pt(0, 5), pt(10, 0), pt(20, 0.0005)],
      closed: false,
    };
    const tpCommit = createInferredConstraintsForNewEntity(
      { ...typedDoc, entities: [...typedDoc.entities, tpPl] },
      tpPl,
      { endSnap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'tp_b', pointIndex: 0 } },
    );
    expect(tpCommit.some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 1)).toBe(true);

    // 99. Round 28: 2,049-point horizontal chain at delta=2.1e-5 keeps Horizontal in BOTH preview & commit (GPT P2 #4)!
    const c2049Doc = createBlankDocument();
    c2049Doc.settings.inferConstraints = true;
    const pts2049: CadEntity[] = Array.from({ length: 2049 }, (_, k) => ({
      ...base,
      id: `c2k_p${k}`,
      type: 'point' as const,
      position: pt(-k, 0),
    }));
    pts2049.push({ ...base, id: 'c2k_end', type: 'point', position: pt(10, 2.1e-5) });
    c2049Doc.entities = pts2049;
    const cons2049: ParametricConstraint[] = [];
    for (let k = 0; k < 2048; k++) {
      cons2049.push({
        id: `c2k_h${k}`,
        category: 'geometric',
        kind: 'horizontal',
        entityIds: [`c2k_p${k}`, `c2k_p${k + 1}`],
      });
    }
    cons2049.push({ id: 'c2k_ffar', category: 'geometric', kind: 'fix', entityIds: ['c2k_p2048'] });
    cons2049.push({ id: 'c2k_fend', category: 'geometric', kind: 'fix', entityIds: ['c2k_end'] });
    c2049Doc.constraints = cons2049;
    const prev2049 = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 2.1e-5),
      snap: { kind: 'node', point: pt(10, 2.1e-5), label: 'Node', guides: [], entityId: 'c2k_end', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c2k_p0', pointIndex: 0 },
      doc: c2049Doc,
      zoom: 2,
    });
    const ln2049 = mkLine('c2k_ln', 0, 0, 10, 2.1e-5);
    const commit2049 = createInferredConstraintsForNewEntity(
      { ...c2049Doc, entities: [...c2049Doc.entities, ln2049] },
      ln2049,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c2k_p0', pointIndex: 0 },
        endSnap: { kind: 'node', point: pt(10, 2.1e-5), label: 'Node', guides: [], entityId: 'c2k_end', pointIndex: 0 },
      },
    );
    expect(commit2049.some((c) => c.kind === 'horizontal')).toBe(true);
    expect(prev2049.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 100. Round 28: Filleted RECTANG (Fillet=1) omits phantom corner coincidences in step-0 & step-1 preview, matching commit (GPT P2 #5)!
    const filRectDoc = createBlankDocument();
    filRectDoc.settings.inferConstraints = true;
    filRectDoc.entities = [
      { ...base, id: 'fr_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'fr_p1', type: 'point', position: pt(10, 10) },
    ];
    const frStep0 = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 0,
      commandNumbers: [0, 1, 0],
      commandPoints: [],
      basePoint: null,
      cursorWorld: pt(0, 0),
      snap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'fr_p0', pointIndex: 0 },
      doc: filRectDoc,
      zoom: 2,
    });
    expect(frStep0.inferred.some((p) => p.kind === 'coincident')).toBe(false);
    const frStep1 = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 1, 0],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 10),
      snap: { kind: 'node', point: pt(10, 10), label: 'Node', guides: [], entityId: 'fr_p1', pointIndex: 0 },
      doc: filRectDoc,
      zoom: 2,
    });
    expect(frStep1.inferred.some((p) => p.kind === 'coincident')).toBe(false);
    expect(frStep1.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(frStep1.inferred.some((p) => p.kind === 'vertical')).toBe(true);
  });

  it('Round 29 regressions: closed 4-vertex PLINE vs RECTANG isolation, 8190-pt local-neighborhood probe speed, corner-cut RECTANG parity, and 180-deg hairpin PLINE probe', async () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 101. Round 29: Closing a 4-vertex PLINE via `C` must NEVER trigger RECTANG's vertex-2 fallback or move a typed intermediate vertex (GPT P1 #1 & Gemini P2-1)!
    const plCloseDoc = createBlankDocument();
    plCloseDoc.settings.inferConstraints = true;
    plCloseDoc.entities = [
      { ...base, id: 'plc_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'plc_p2', type: 'point', position: pt(10, 10.0005) },
    ];
    plCloseDoc.constraints = [
      { id: 'plc_f0', category: 'geometric', kind: 'fix', entityIds: ['plc_p0'] },
      { id: 'plc_f2', category: 'geometric', kind: 'fix', entityIds: ['plc_p2'] },
    ];
    let st = startCommand('PLINE', plCloseDoc, new Set()).nextState!;
    st = handleCommandInput(st, '0,0', plCloseDoc, pt(0, 0), 0.5).nextState!;
    st = handleCommandInput(st, '10,0', plCloseDoc, pt(10, 0), 0.5).nextState!;
    st = handleCommandInput(st, '10,10', plCloseDoc, pt(10, 10), 0.5).nextState!;
    st = handleCommandPoint(st, pt(0, 10), plCloseDoc, 0.5).nextState!;
    const closeRes = handleCommandInput(st, 'C', plCloseDoc, pt(0, 10), 0.5);
    expect(closeRes.docPatch).toBeDefined();
    const afterClose = closeRes.docPatch!(plCloseDoc);
    const closedPl = afterClose.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(closedPl.closed).toBe(true);
    expect(closedPl.vertices.length).toBe(4);
    expect(
      (afterClose.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('plc_p2')),
    ).toBe(false);
    const solvedClose = solveConstraintsSafe(afterClose);
    const solvedPl = solvedClose.doc.entities.find((e): e is PolylineEntity => e.id === closedPl.id)!;
    expect(solvedPl.vertices[2].y).toBeCloseTo(10, 6);
    expect(solvedPl.vertices[3].y).toBeCloseTo(10, 6);

    // 102. Round 29: 8,190-point horizontal chain hovering 4 fresh fixed targets at delta=2.1e-5 runs via local R-hop neighborhood (<25ms cold each, was 254-317ms)!
    // `chainLen` points in a horizontal chain, fixed at the far end, plus 4 fixed targets; the test's own size is 8,190.
    const mkChainDoc = (chainLen: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      const pts: CadEntity[] = Array.from({ length: chainLen }, (_, k) => ({
        ...base,
        id: `c8k_p${k}`,
        type: 'point' as const,
        position: pt(-k, 0),
      }));
      const targets = [0, 1, 2, 3].map((idx) => ({
        ...base,
        id: `c8k_t${idx}`,
        type: 'point' as const,
        position: pt(10 + idx, 2.1e-5),
      }));
      d.entities = [...pts, ...targets];
      const cons: ParametricConstraint[] = [];
      for (let k = 0; k < chainLen - 1; k++) {
        cons.push({
          id: `c8k_h${k}`,
          category: 'geometric',
          kind: 'horizontal',
          entityIds: [`c8k_p${k}`, `c8k_p${k + 1}`],
        });
      }
      cons.push({ id: 'c8k_ffar', category: 'geometric', kind: 'fix', entityIds: [`c8k_p${chainLen - 1}`] });
      for (const t of targets) {
        cons.push({ id: `c8k_f_${t.id}`, category: 'geometric', kind: 'fix', entityIds: [t.id] });
      }
      d.constraints = cons;
      return { d, targets };
    };
    // Warm graph cache once (just like document load before hovering targets). The anchor graph memoizes each
    // probe (hvProbeMemo) and is cached by constraint-array identity, so every timed run gets a new constraint array,
    // warmed this way, and hovers a target its graph has not seen.
    const newGraphCopy = (d: CadDocument): CadDocument => ({ ...d, constraints: d.constraints!.slice() });
    const warmChainDoc = (d: CadDocument) => {
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 0,
        commandPoints: [],
        basePoint: null,
        cursorWorld: pt(0, 0),
        snap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c8k_p0', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
      return d;
    };
    const hoverChainTarget = (d: CadDocument, t: { id: string; position: { x: number; y: number } }) =>
      inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        basePoint: pt(0, 0),
        cursorWorld: t.position,
        snap: { kind: 'node', point: t.position, label: 'Node', guides: [], entityId: t.id, pointIndex: 0 },
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'c8k_p0', pointIndex: 0 },
        doc: d,
        zoom: 2,
      });
    const chain8k = mkChainDoc(8190);
    const chain2k = mkChainDoc(2048);
    // The probe is local, so its cost must not follow the chain length faster than linearly (measured 1.9-3.8 for 4x).
    // One growth check per target, each on the chain built once per size with a new constraint array per run.
    chain8k.targets.forEach((t, i) => {
      const hover = runOnce(() => warmChainDoc(newGraphCopy(chain8k.d)), (d) => hoverChainTarget(d, t)).result;
      expect(hover.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
      expectGrowthUnder(
        `R29 cold hover on a horizontal chain of n points, target ${t.id}`,
        [2048, 8190],
        (n) => {
          const { d, targets } = n === 8190 ? chain8k : chain2k;
          return { d: warmChainDoc(newGraphCopy(d)), t: targets[i] };
        },
        ({ d, t: target }) => hoverChainTarget(d, target),
        NEAR_CONSTANT_LIMIT,
      );
    });

    // 103. Round 29: Corner-cut RECTANG commit & preview parity (fillet=1 at (0,1), chamfer=5 rot=45°, oversized fillet=5 on 4x4 rect) (GPT P2 #1, Claude P2-1/P2-2, Gemini P2-2)!
    const rFilDoc = createBlankDocument();
    rFilDoc.settings.inferConstraints = true;
    rFilDoc.entities = [{ ...base, id: 'rf_q', type: 'point', position: pt(0, 1) }];
    let rSt = startCommand('RECTANG', rFilDoc, new Set()).nextState!;
    rSt = handleCommandInput(rSt, 'F', rFilDoc, pt(0, 0), 0.5).nextState!;
    rSt = handleCommandInput(rSt, '1', rFilDoc, pt(0, 0), 0.5).nextState!;
    rSt = handleCommandPoint(rSt, pt(0, 0), rFilDoc, 0.5).nextState!;
    const rFilAfter = handleCommandPoint(rSt, pt(10, 10), rFilDoc, 0.5).docPatch!(rFilDoc);
    expect((rFilAfter.constraints ?? []).some((c) => c.kind === 'coincident')).toBe(false);

    // 10x10 rectangle with chamfer=5 and rotation=45° produces H/V diamond edges in BOTH preview & commit!
    const rChPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [5, 0, 45],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, Math.SQRT2 * 10),
      snap: null,
      doc: rFilDoc,
      zoom: 2,
    });
    expect(rChPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(rChPrev.inferred.some((p) => p.kind === 'vertical')).toBe(true);

    // Oversized fillet=5 on 4x4 rect falls back to sharp corners -> step-1 preview shows corner-0 coincidence matching commit!
    const rSmallDoc = createBlankDocument();
    rSmallDoc.settings.inferConstraints = true;
    rSmallDoc.entities = [{ ...base, id: 'rs_p0', type: 'point', position: pt(0, 0) }];
    const rSmallPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 5, 0],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(4, 4),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'rs_p0', pointIndex: 0 },
      doc: rSmallDoc,
      zoom: 2,
    });
    expect(rSmallPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'rs_p0')).toBe(true);

    // 104. Round 29: 180° hairpin PLINE does not self-collapse synthetic probe polyline (Gemini P2-3)!
    const hpPlineDoc = createBlankDocument();
    hpPlineDoc.settings.inferConstraints = true;
    hpPlineDoc.entities = [
      { ...base, id: 'hp2_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'hp2_p1', type: 'point', position: pt(-10, 0) },
      { ...base, id: 'hp2_end', type: 'point', position: pt(0, 2.5e-6) },
    ];
    hpPlineDoc.constraints = [
      { id: 'hp2_h', category: 'geometric', kind: 'horizontal', entityIds: ['hp2_p0', 'hp2_p1'] },
      { id: 'hp2_f1', category: 'geometric', kind: 'fix', entityIds: ['hp2_p1'] },
      { id: 'hp2_fe', category: 'geometric', kind: 'fix', entityIds: ['hp2_end'] },
    ];
    const hp2Prev = inferLiveDrawingConstraints({
      commandName: 'PLINE',
      commandStep: 2,
      commandPoints: [pt(0, 0), pt(100, 0)],
      polyVerts: [pt(0, 0), pt(100, 0)],
      basePoint: pt(100, 0),
      cursorWorld: pt(0, 2.5e-6),
      snap: { kind: 'node', point: pt(0, 2.5e-6), label: 'Node', guides: [], entityId: 'hp2_end', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'hp2_p0', pointIndex: 0 },
      doc: hpPlineDoc,
      zoom: 2,
    });
    const hp2Pl: PolylineEntity = {
      ...base,
      id: 'hp2_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(100, 0), pt(0, 2.5e-6)],
      closed: false,
    };
    const hp2Commit = createInferredConstraintsForNewEntity(
      { ...hpPlineDoc, entities: [...hpPlineDoc.entities, hp2Pl] },
      hp2Pl,
      {
        startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'hp2_p0', pointIndex: 0 },
        endSnap: { kind: 'node', point: pt(0, 2.5e-6), label: 'Node', guides: [], entityId: 'hp2_end', pointIndex: 0 },
      },
    );
    expect(hp2Commit.some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 1)).toBe(true);
    expect(hp2Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
  });

  it('Round 30 regressions: explicit typed polar angle & length priority, compact polyline H/V probe (8185/8193 verts), CIRCLE 2P center isolation, and degenerate/rotated RECTANG step-1 parity', async () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 105. Round 30: Explicit typed `@1000<0.05` on LINE & PLINE preserves Y ≈ 0.872665, and typed length `10` is not stretched to `10.0005` (GPT P1)!
    const polarDoc = createBlankDocument();
    polarDoc.settings.inferConstraints = true;
    polarDoc.settings.autoDimConstraints = true;
    let lSt = startCommand('LINE', polarDoc, new Set()).nextState!;
    lSt = handleCommandInput(lSt, '0,0', polarDoc, pt(0, 0), 0.5).nextState!;
    const lAfter = handleCommandInput(lSt, '@1000<0.05', polarDoc, pt(1000, 0.87), 0.5).docPatch!(polarDoc);
    const lSolved = solveConstraintsSafe(lAfter).doc;
    const lEnt = lSolved.entities.find((e): e is LineEntity => e.type === 'line')!;
    expect(lEnt.p2.y).toBeCloseTo(1000 * Math.sin(0.05 * DEG2RAD), 4);
    expect((lSolved.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);

    let plSt = startCommand('PLINE', polarDoc, new Set()).nextState!;
    plSt = handleCommandInput(plSt, '0,0', polarDoc, pt(0, 0), 0.5).nextState!;
    plSt = handleCommandInput(plSt, '@1000<0.05', polarDoc, pt(1000, 0.87), 0.5).nextState!;
    const plAfter = handleCommandInput(plSt, '', polarDoc, pt(1000, 0.87), 0.5).docPatch!(polarDoc);
    const plSolved = solveConstraintsSafe(plAfter).doc;
    const plEnt = plSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(plEnt.vertices[1].y).toBeCloseTo(1000 * Math.sin(0.05 * DEG2RAD), 4);
    expect((plSolved.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);

    // Typed length `10` with fixed points (0,0) and (10.0005,0) keeps exact length 10!
    const lenDoc = createBlankDocument();
    lenDoc.settings.inferConstraints = true;
    lenDoc.settings.autoDimConstraints = true;
    lenDoc.entities = [
      { ...base, id: 'ld_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'ld_p1', type: 'point', position: pt(10.0005, 0) },
    ];
    lenDoc.constraints = [
      { id: 'ld_f0', category: 'geometric', kind: 'fix', entityIds: ['ld_p0'] },
      { id: 'ld_f1', category: 'geometric', kind: 'fix', entityIds: ['ld_p1'] },
    ];
    let ldSt = startCommand('LINE', lenDoc, new Set()).nextState!;
    ldSt = handleCommandPoint(ldSt, pt(0, 0), lenDoc, 0.5).nextState!;
    const ldAfter = handleCommandInput(ldSt, '10', lenDoc, pt(20, 0), 0.5).docPatch!(lenDoc);
    const ldSolved = solveConstraintsSafe(ldAfter).doc;
    const ldEnt = ldSolved.entities.find((e): e is LineEntity => e.type === 'line')!;
    expect(dist(ldEnt.p1, ldEnt.p2)).toBeCloseTo(10, 6);
    expect((ldSolved.constraints ?? []).some((c) => c.kind === 'distance' && c.targetValue === 10)).toBe(true);

    // 106. Round 30: Compact polyline H/V probe handles 8,185 & 8,193 vertices fast (<25ms, was 72-106ms) with exact commit parity (GPT P2 #2 & #3)!
    for (const vCount of [8185, 8193]) {
      const mkBpDoc = (n: number) => {
        const bpDoc = createBlankDocument();
        bpDoc.settings.inferConstraints = true;
        bpDoc.entities = [
          {
            ...base,
            id: 'bp_poly',
            type: 'polyline',
            vertices: Array.from({ length: n }, (_, k) => ({ x: -k, y: 0 })),
            closed: false,
          },
          { ...base, id: 'bp_fix40', type: 'point', position: pt(-40, 0) },
          { ...base, id: 'bp_t25', type: 'point', position: pt(10, 2.5e-5) },
        ];
        const bpCons: ParametricConstraint[] = [
          { id: 'bp_f40', category: 'geometric', kind: 'fix', entityIds: ['bp_fix40'] },
          { id: 'bp_ft', category: 'geometric', kind: 'fix', entityIds: ['bp_t25'] },
          { id: 'bp_c40', category: 'geometric', kind: 'coincident', entityIds: ['bp_fix40', 'bp_poly'], pointIndices: [0, 40] },
        ];
        for (let k = 0; k < 40; k++) {
          bpCons.push({
            id: `bp_h_${k}`,
            category: 'geometric',
            kind: 'horizontal',
            entityIds: ['bp_poly'],
            pointIndices: [k, k + 1],
          });
        }
        bpDoc.constraints = bpCons;
        return bpDoc;
      };
      const bpProbe = (d: CadDocument) =>
        inferLiveDrawingConstraints({
          commandName: 'LINE',
          commandStep: 1,
          commandPoints: [pt(0, 0)],
          basePoint: pt(0, 0),
          cursorWorld: pt(10, 2.5e-5),
          snap: { kind: 'node', point: pt(10, 2.5e-5), label: 'Node', guides: [], entityId: 'bp_t25', pointIndex: 0 },
          startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'bp_poly', pointIndex: 0 },
          doc: d,
          zoom: 2,
        });
      const bpPrev = runOnce(() => mkBpDoc(vCount), bpProbe).result;
      expect(bpPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
      // The compacted probe keeps only the constrained vertices, so it grows less than linearly with the polyline.
      expectGrowthUnder(`R30 cold compact H/V probe on an n-vertex polyline (${vCount})`, [Math.round(vCount / 4), vCount], mkBpDoc, bpProbe, SUBLINEAR_LIMIT);
    }

    // 1-edge 8,193-vertex polyline at dy=3.9e-6 rejects Horizontal in BOTH preview & commit!
    const bp1Doc = createBlankDocument();
    bp1Doc.settings.inferConstraints = true;
    bp1Doc.entities = [
      {
        ...base,
        id: 'bp1_poly',
        type: 'polyline',
        vertices: Array.from({ length: 8193 }, (_, k) => ({ x: -k, y: 0 })),
        closed: false,
      },
      { ...base, id: 'bp1_fix1', type: 'point', position: pt(-1, 0) },
      { ...base, id: 'bp1_t', type: 'point', position: pt(10, 3.9e-6) },
    ];
    bp1Doc.constraints = [
      { id: 'bp1_f1', category: 'geometric', kind: 'fix', entityIds: ['bp1_fix1'] },
      { id: 'bp1_ft', category: 'geometric', kind: 'fix', entityIds: ['bp1_t'] },
      { id: 'bp1_c1', category: 'geometric', kind: 'coincident', entityIds: ['bp1_fix1', 'bp1_poly'], pointIndices: [0, 1] },
      { id: 'bp1_h0', category: 'geometric', kind: 'horizontal', entityIds: ['bp1_poly'], pointIndices: [0, 1] },
    ];
    const bp1Prev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 3.9e-6),
      snap: { kind: 'node', point: pt(10, 3.9e-6), label: 'Node', guides: [], entityId: 'bp1_t', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'bp1_poly', pointIndex: 0 },
      doc: bp1Doc,
      zoom: 2,
    });
    expect(bp1Prev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // 107. Round 30: CIRCLE 2P never silently steals its computed midpoint center to a nearby fixed point (GPT P2 #4)!
    const c2pDoc = createBlankDocument();
    c2pDoc.settings.inferConstraints = true;
    c2pDoc.entities = [{ ...base, id: 'c2p_p', type: 'point', position: pt(0, 0.0005) }];
    c2pDoc.constraints = [{ id: 'c2p_f', category: 'geometric', kind: 'fix', entityIds: ['c2p_p'] }];
    let cSt = startCommand('CIRCLE', c2pDoc, new Set()).nextState!;
    cSt = handleCommandInput(cSt, '2P', c2pDoc, pt(0, 0), 0.5).nextState!;
    cSt = handleCommandPoint(cSt, pt(-5, 0), c2pDoc, 0.5).nextState!;
    const c2pAfter = handleCommandPoint(cSt, pt(5, 0), c2pDoc, 0.5).docPatch!(c2pDoc);
    const c2pSolved = solveConstraintsSafe(c2pAfter).doc;
    const c2pEnt = c2pSolved.entities.find((e): e is CircleEntity => e.type === 'circle')!;
    expect(c2pEnt.center.x).toBeCloseTo(0, 6);
    expect(c2pEnt.center.y).toBeCloseTo(0, 6);
    expect((c2pSolved.constraints ?? []).some((c) => c.kind === 'coincident')).toBe(false);

    // 108. Round 30: Degenerate zero-width/height RECTANG emits no phantom badges, and rotated sharp RECTANG shows corner-0 coincidence at step 1 (Gemini P2-1 & Claude P2-2)!
    const degRectDoc = createBlankDocument();
    degRectDoc.settings.inferConstraints = true;
    degRectDoc.entities = [
      { ...base, id: 'dr_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'dr_p1', type: 'point', position: pt(10, 0) },
    ];
    const degPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 1, 0],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0),
      snap: { kind: 'node', point: pt(10, 0), label: 'Node', guides: [], entityId: 'dr_p1', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'dr_p0', pointIndex: 0 },
      doc: degRectDoc,
      zoom: 2,
    });
    expect(degPrev.inferred).toHaveLength(0);

    const rotSharpPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 0, 45],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10),
      snap: null,
      startSnap: { kind: 'node', point: pt(0, 0), label: 'Node', guides: [], entityId: 'dr_p0', pointIndex: 0 },
      doc: degRectDoc,
      zoom: 2,
    });
    expect(rotSharpPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'dr_p0')).toBe(true);
  });

  it('Round 31 regressions: DYNMODE PLINE distance isolation, polar expressions/scientific notation, shared polyline compaction (angle/round/sentinel/100k speed), CIRCLE 2P tangent & ARC derived-center isolation, and RECTANG R 0.05', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 109. Round 31: Dynamic PLINE direct distance entry (`10`) with forwarded hover `coincident` preview near fixed `(10.0005, 0)` preserves exact length `10` (Auto-Dim ON & OFF)!
    for (const autoDimOn of [true, false]) {
      const dpDoc = createBlankDocument();
      dpDoc.settings.inferConstraints = true;
      dpDoc.settings.autoDimConstraints = autoDimOn;
      dpDoc.entities = [
        { ...base, id: 'dp_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'dp_p1', type: 'point', position: pt(10.0005, 0) },
      ];
      dpDoc.constraints = [
        { id: 'dp_f0', category: 'geometric', kind: 'fix', entityIds: ['dp_p0'] },
        { id: 'dp_f1', category: 'geometric', kind: 'fix', entityIds: ['dp_p1'] },
      ];
      let pSt = startCommand('PLINE', dpDoc, new Set()).nextState!;
      pSt = handleCommandPoint(pSt, pt(0, 0), dpDoc, 0.5).nextState!;
      const liveHover = inferLiveDrawingConstraints({
        commandName: 'PLINE',
        commandStep: 1,
        commandPoints: [pt(0, 0)],
        polyVerts: [{ x: 0, y: 0 }],
        basePoint: pt(0, 0),
        cursorWorld: pt(10, 0),
        snap: null,
        doc: dpDoc,
        zoom: 2,
      });
      // Even if a caller forwards raw liveHover.inferred containing an ambient `coincident`, handleCommandInput + commit must preserve typed length 10!
      expect(liveHover.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'dp_p1')).toBe(true);
      pSt = handleCommandInput(pSt, '10', dpDoc, pt(10, 0), 0.5, undefined, { inferredPreviews: liveHover.inferred }).nextState!;
      const dpCommit = handleCommandInput(pSt, '', dpDoc, pt(10, 0), 0.5).docPatch!(dpDoc);
      const dpSolved = solveConstraintsSafe(dpCommit).doc;
      const pl = dpSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(Math.hypot(pl.vertices[1].x - pl.vertices[0].x, pl.vertices[1].y - pl.vertices[0].y)).toBeCloseTo(10, 6);
      expect((dpSolved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('dp_p1'))).toBe(false);
    }

    // 110. Round 31: Polar expressions & scientific notation (`@1000<1/20`, `@1e3<0.05`, `@1000.<5e-2`) preserve exact Y ≈ 0.872665 on LINE and PLINE!
    const expectedY = 1000 * Math.sin((0.05 * Math.PI) / 180);
    for (const expr of ['@1000<1/20', '@1e3<0.05', '@1000.<5e-2']) {
      for (const cmd of ['LINE', 'PLINE'] as const) {
        for (const autoDimOn of [true, false]) {
          const doc = createBlankDocument();
          doc.settings.inferConstraints = true;
          doc.settings.autoDimConstraints = autoDimOn;
          let st = startCommand(cmd, doc, new Set()).nextState!;
          st = handleCommandInput(st, '0,0', doc, pt(0, 0), 0.5).nextState!;
          const res = handleCommandInput(st, expr, doc, pt(1000, 0), 0.5);
          const committed =
            cmd === 'LINE'
              ? res.docPatch!(doc)
              : handleCommandInput(res.nextState!, '', doc, pt(1000, 0), 0.5).docPatch!(doc);
          const solved = solveConstraintsSafe(committed).doc;
          expect((solved.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);
          if (cmd === 'LINE') {
            const ln = solved.entities.find((e): e is LineEntity => e.type === 'line')!;
            expect(ln.p2.y).toBeCloseTo(expectedY, 4);
          } else {
            const pl = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
            expect(pl.vertices[1].y).toBeCloseTo(expectedY, 4);
          }
        }
      }
    }

    // 111. Round 31: Shared polyline compaction handles mixed `angle` + 40 H-edges on a 100k-vertex polyline (<100ms),
    // unindexed 2-entity circle+polyline constraints (round default=2), and non-adjacent vertices with sentinel (no phantom collapse)!
    const mkBigCompactDoc = (vCount: number) => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [
        {
          ...base,
          id: 'b100k_poly',
          type: 'polyline',
          vertices: Array.from({ length: vCount }, (_, k) => ({ x: -k, y: 0 })),
          closed: false,
        },
        { ...base, id: 'b100k_f', type: 'point', position: pt(-40, 0) },
        { ...base, id: 'b100k_t', type: 'point', position: pt(10, 5e-5) },
      ];
      d.constraints = [
        { id: 'b100k_fixf', category: 'geometric', kind: 'fix', entityIds: ['b100k_f'] },
        { id: 'b100k_fixt', category: 'geometric', kind: 'fix', entityIds: ['b100k_t'] },
        { id: 'b100k_cf', category: 'geometric', kind: 'coincident', entityIds: ['b100k_f', 'b100k_poly'], pointIndices: [0, 40] },
        { id: 'b100k_ang', category: 'dimensional', kind: 'angle', entityIds: ['b100k_poly'], pointIndices: [40, 41], targetValue: 180 },
        ...Array.from({ length: 40 }, (_, k) => ({
          id: `b100k_h_${k}`,
          category: 'geometric' as const,
          kind: 'horizontal' as const,
          entityIds: ['b100k_poly'],
          pointIndices: [k, k + 1],
        })),
      ];
      return d;
    };
    // Cold preview + commit inference + solve, as one user action; every run gets a newly built drawing.
    const bigTiming = expectGrowthUnder(
      'R31 compacted preview + commit + solve on an n-vertex polyline',
      [25_000, 100_000],
      mkBigCompactDoc,
      (d) => {
        const prev = inferLiveDrawingConstraints({
          commandName: 'LINE',
          commandStep: 1,
          commandPoints: [pt(0, 0)],
          basePoint: pt(0, 0),
          cursorWorld: pt(10, 5e-5),
          snap: { kind: 'node', point: pt(10, 5e-5), label: 'Node', guides: [], entityId: 'b100k_t', pointIndex: 0 },
          startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'b100k_poly', pointIndex: 0 },
          doc: d,
          zoom: 2,
        });
        const newLine: LineEntity = { ...base, id: 'b100k_new', type: 'line', p1: pt(0, 0), p2: pt(10, 5e-5) };
        const withNew = { ...d, entities: [...d.entities, newLine] };
        const commitCons = createInferredConstraintsForNewEntity(withNew, newLine, {
          startSnap: { kind: 'endpoint', point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'b100k_poly', pointIndex: 0 },
          endSnap: { kind: 'node', point: pt(10, 5e-5), label: 'Node', guides: [], entityId: 'b100k_t', pointIndex: 0 },
        });
        const solved = solveConstraintsSafe({
          ...withNew,
          constraints: [...(withNew.constraints ?? []), ...commitCons],
        });
        return { prev, commitCons, solved };
      },
      NEAR_CONSTANT_LIMIT,
    );
    const { prev: bigPrev, commitCons: bigCommitCons, solved: bigSolved } = bigTiming.result;
    expect(bigPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(bigCommitCons.some((c) => c.kind === 'horizontal'));
    expect(bigSolved.rolledBack).toBe(false);

    // Unindexed 2-entity circle + >64-vertex polyline constraint preserves round center index 2 (Claude/Gemini P2-1)
    const roundPolyDoc = createBlankDocument();
    roundPolyDoc.settings.inferConstraints = true;
    roundPolyDoc.entities = [
      { ...base, id: 'rp_c', type: 'circle', center: pt(0, 0), radius: 5 },
      {
        ...base,
        id: 'rp_poly',
        type: 'polyline',
        vertices: Array.from({ length: 80 }, (_, k) => ({ x: 10 + k, y: 0 })),
        closed: false,
      },
      { ...base, id: 'rp_t', type: 'point', position: pt(20, 0.0005) },
    ];
    roundPolyDoc.constraints = [
      { id: 'rp_fc', category: 'geometric', kind: 'fix', entityIds: ['rp_c'] },
      { id: 'rp_ft', category: 'geometric', kind: 'fix', entityIds: ['rp_t'] },
      { id: 'rp_hd', category: 'dimensional', kind: 'verticalDist', entityIds: ['rp_c', 'rp_poly'], targetValue: 0 },
    ];
    const rpPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0.0005),
      snap: { kind: 'node', point: pt(20, 0.0005), label: 'Node', guides: [], entityId: 'rp_t', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(10, 0), label: 'Endpoint', guides: [], entityId: 'rp_poly', pointIndex: 0 },
      doc: roundPolyDoc,
      zoom: 2,
    });
    expect(rpPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(false);

    // Non-adjacent vertices v[0]=(0,0) and v[50]=(0,0.0005) on a >64-vertex polyline separated by sentinel never falsely collapse (Gemini P2-4)
    const sentDoc = createBlankDocument();
    sentDoc.settings.inferConstraints = true;
    sentDoc.entities = [
      {
        ...base,
        id: 'sent_poly',
        type: 'polyline',
        vertices: Array.from({ length: 80 }, (_, k) =>
          k === 0 ? { x: 0, y: 0 } : k === 50 ? { x: 0, y: 0.0005 } : { x: 500 + k * 10, y: 500 },
        ),
        closed: false,
      },
      { ...base, id: 'sent_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'sent_t', type: 'point', position: pt(10, 0) },
    ];
    sentDoc.constraints = [
      { id: 'sent_fp0', category: 'geometric', kind: 'fix', entityIds: ['sent_p0'] },
      { id: 'sent_ft', category: 'geometric', kind: 'fix', entityIds: ['sent_t'] },
      { id: 'sent_c0', category: 'geometric', kind: 'coincident', entityIds: ['sent_p0', 'sent_poly'], pointIndices: [0, 0] },
    ];
    const sentPrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0.0005)],
      basePoint: pt(0, 0.0005),
      cursorWorld: pt(10, 0),
      snap: { kind: 'node', point: pt(10, 0), label: 'Node', guides: [], entityId: 'sent_t', pointIndex: 0 },
      startSnap: { kind: 'endpoint', point: pt(0, 0.0005), label: 'Endpoint', guides: [], entityId: 'sent_poly', pointIndex: 50 },
      doc: sentDoc,
      zoom: 2,
    });
    expect(sentPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);

    // 112. Round 31: CIRCLE 2P with tangent OSNAP on diameter point 2 emits no unpreviewed `tangent` and preserves center `(0,0)` & radius `5`!
    const c2pTanDoc = createBlankDocument();
    c2pTanDoc.settings.inferConstraints = true;
    c2pTanDoc.entities = [
      { ...base, id: 'c2t_ln', type: 'line', p1: pt(5, -10), p2: pt(5, 10) },
    ];
    c2pTanDoc.constraints = [{ id: 'c2t_f', category: 'geometric', kind: 'fix', entityIds: ['c2t_ln'] }];
    let c2tSt = startCommand('CIRCLE', c2pTanDoc, new Set()).nextState!;
    c2tSt = handleCommandInput(c2tSt, '2P', c2pTanDoc, pt(0, 0), 0.5).nextState!;
    c2tSt = handleCommandPoint(c2tSt, pt(-5, 0), c2pTanDoc, 0.5).nextState!;
    const c2tAfter = handleCommandPoint(c2tSt, pt(5, 0), c2pTanDoc, 0.5, {
      endSnap: { kind: 'tangent', point: pt(5, 0), label: 'Tangent', guides: [], entityId: 'c2t_ln' },
    }).docPatch!(c2pTanDoc);
    expect((c2tAfter.constraints ?? []).some((c) => c.kind === 'tangent')).toBe(false);
    const c2tCirc = c2tAfter.entities.find((e): e is CircleEntity => e.type === 'circle')!;
    expect(c2tCirc.center.x).toBeCloseTo(0, 6);
    expect(c2tCirc.radius).toBeCloseTo(5, 6);

    // 113. Round 31: ARC 3P (derived center) near a fixed circle center never emits unpreviewed `concentric` and keeps snapped endpoints!
    const arc3pDoc = createBlankDocument();
    arc3pDoc.settings.inferConstraints = true;
    arc3pDoc.entities = [
      { ...base, id: 'a3p_c', type: 'circle', center: pt(0, 0.0005), radius: 2 },
      { ...base, id: 'a3p_p0', type: 'point', position: pt(-5, 0) },
      { ...base, id: 'a3p_p2', type: 'point', position: pt(5, 0) },
    ];
    arc3pDoc.constraints = [
      { id: 'a3p_fc', category: 'geometric', kind: 'fix', entityIds: ['a3p_c'] },
      { id: 'a3p_f0', category: 'geometric', kind: 'fix', entityIds: ['a3p_p0'] },
      { id: 'a3p_f2', category: 'geometric', kind: 'fix', entityIds: ['a3p_p2'] },
    ];
    let a3St = startCommand('ARC', arc3pDoc, new Set()).nextState!;
    a3St = handleCommandPoint(a3St, pt(-5, 0), arc3pDoc, 0.5, {
      startSnap: { kind: 'node', point: pt(-5, 0), label: 'Node', guides: [], entityId: 'a3p_p0', pointIndex: 0 },
    }).nextState!;
    a3St = handleCommandPoint(a3St, pt(0, 5), arc3pDoc, 0.5).nextState!;
    const a3After = handleCommandPoint(a3St, pt(5, 0), arc3pDoc, 0.5, {
      endSnap: { kind: 'node', point: pt(5, 0), label: 'Node', guides: [], entityId: 'a3p_p2', pointIndex: 0 },
    }).docPatch!(arc3pDoc);
    expect((a3After.constraints ?? []).some((c) => c.kind === 'concentric')).toBe(false);
    expect((a3After.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);

    // 114. Round 31: RECTANG with explicit non-cardinal rotation `R 0.05` emits zero H/V in BOTH preview and commit, while `chamfer=5, R 45` keeps exact 0°/90° chamfer H/V!
    const rectRotDoc = createBlankDocument();
    rectRotDoc.settings.inferConstraints = true;
    const rot005Prev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [0, 0, 0.05],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(1000, 1000),
      snap: null,
      doc: rectRotDoc,
      zoom: 2,
    });
    expect(rot005Prev.inferred.some((p) => p.kind === 'horizontal' || p.kind === 'vertical')).toBe(false);

    let rSt = startCommand('RECTANG', rectRotDoc, new Set()).nextState!;
    rSt = handleCommandInput(rSt, 'R', rectRotDoc, pt(0, 0), 0.5).nextState!;
    rSt = handleCommandInput(rSt, '0.05', rectRotDoc, pt(0, 0), 0.5).nextState!;
    rSt = handleCommandPoint(rSt, pt(0, 0), rectRotDoc, 0.5).nextState!;
    const rAfter = handleCommandPoint(rSt, pt(1000, 1000), rectRotDoc, 0.5).docPatch!(rectRotDoc);
    const rSolved = solveConstraintsSafe(rAfter).doc;
    expect((rSolved.constraints ?? []).some((c) => c.kind === 'horizontal' || c.kind === 'vertical')).toBe(false);
    const rPoly = rSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(rPoly.vertices[1].y).toBeGreaterThan(0.8);

    const rot45ChamfPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandNumbers: [5, 0, 45],
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 100),
      snap: null,
      doc: rectRotDoc,
      zoom: 2,
    });
    expect(rot45ChamfPrev.inferred.some((p) => p.kind === 'horizontal')).toBe(true);
    expect(rot45ChamfPrev.inferred.some((p) => p.kind === 'vertical')).toBe(true);
  });

  it('Round 32 regressions: typed Cartesian/abs-polar slope preservation, RECTANG Dimensions isolation, signed/short direct distance, ARC 3P explicit-snap priority & CSA/CSL/SCA/SCL derived-end isolation, and compacted 100k live grip preview', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 115. Round 32: Typed Cartesian (`@1000,1`, `1000,0.5`) and absolute polar (`1000<0.05`) never flatten to Horizontal on LINE or PLINE (Auto-Dim ON & OFF),
    // while exact cardinal `@1000,0` still infers Horizontal and mixed typed+clicked PLINE keeps typed slope while clicking near-H infers H!
    const slopeCases: Array<{ input: string; expectedY: number }> = [
      { input: '@1000,1', expectedY: 1 },
      { input: '1000,0.5', expectedY: 0.5 },
      { input: '1000<0.05', expectedY: 1000 * Math.sin((0.05 * Math.PI) / 180) },
    ];
    for (const { input, expectedY } of slopeCases) {
      for (const cmd of ['LINE', 'PLINE'] as const) {
        for (const autoDimOn of [true, false]) {
          const doc = createBlankDocument();
          doc.settings.inferConstraints = true;
          doc.settings.autoDimConstraints = autoDimOn;
          let st = startCommand(cmd, doc, new Set()).nextState!;
          st = handleCommandInput(st, '0,0', doc, pt(0, 0), 0.5).nextState!;
          const res = handleCommandInput(st, input, doc, pt(1000, 0), 0.5);
          const committed =
            cmd === 'LINE'
              ? res.docPatch!(doc)
              : handleCommandInput(res.nextState!, '', doc, pt(1000, 0), 0.5).docPatch!(doc);
          const solved = solveConstraintsSafe(committed).doc;
          expect((solved.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(false);
          if (cmd === 'LINE') {
            const ln = solved.entities.find((e): e is LineEntity => e.type === 'line')!;
            expect(ln.p2.y).toBeCloseTo(expectedY, 4);
          } else {
            const pl = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
            expect(pl.vertices[1].y).toBeCloseTo(expectedY, 4);
          }
        }
      }
    }
    // Mixed typed + clicked PLINE: seg 0 typed `@1000,1` (stays y=1, no H), seg 1 clicked near-H (1000,1)->(2000,1.2) infers H!
    const mixDoc = createBlankDocument();
    mixDoc.settings.inferConstraints = true;
    mixDoc.settings.autoDimConstraints = false;
    let mSt = startCommand('PLINE', mixDoc, new Set()).nextState!;
    mSt = handleCommandInput(mSt, '0,0', mixDoc, pt(0, 0), 0.5).nextState!;
    mSt = handleCommandInput(mSt, '@1000,1', mixDoc, pt(1000, 1), 0.5).nextState!;
    mSt = handleCommandPoint(mSt, pt(2000, 1.2), mixDoc, 0.5).nextState!;
    const mixCommitted = handleCommandInput(mSt, '', mixDoc, pt(2000, 1.2), 0.5).docPatch!(mixDoc);
    const mixSolved = solveConstraintsSafe(mixCommitted).doc;
    const mixPl = mixSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(mixPl.vertices[1].y).toBeCloseTo(1, 6);
    expect((mixSolved.constraints ?? []).some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 0)).toBe(false);
    expect((mixSolved.constraints ?? []).some((c) => c.kind === 'horizontal' && c.pointIndices?.[0] === 1)).toBe(true);

    // 116. Round 32: RECTANG Dimensions (`D 100 50`) never steals opposite corner to ambient fixed `(100.0005, 50)` (Auto-Dim ON & OFF)!
    for (const autoDimOn of [true, false]) {
      const rdDoc = createBlankDocument();
      rdDoc.settings.inferConstraints = true;
      rdDoc.settings.autoDimConstraints = autoDimOn;
      rdDoc.entities = [
        { ...base, id: 'rd_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'rd_p2', type: 'point', position: pt(100.0005, 50) },
      ];
      rdDoc.constraints = [
        { id: 'rd_f0', category: 'geometric', kind: 'fix', entityIds: ['rd_p0'] },
        { id: 'rd_f2', category: 'geometric', kind: 'fix', entityIds: ['rd_p2'] },
      ];
      let st = startCommand('RECTANG', rdDoc, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), rdDoc, 0.5).nextState!;
      st = handleCommandInput(st, 'D', rdDoc, pt(10, 10), 0.5).nextState!;
      st = handleCommandInput(st, '100', rdDoc, pt(10, 10), 0.5).nextState!;
      const after = handleCommandInput(st, '50', rdDoc, pt(10, 10), 0.5).docPatch!(rdDoc);
      const solved = solveConstraintsSafe(after).doc;
      const rect = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(Math.abs(rect.vertices[1].x - rect.vertices[0].x)).toBeCloseTo(100, 6);
      expect(Math.abs(rect.vertices[2].y - rect.vertices[1].y)).toBeCloseTo(50, 6);
      expect((solved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('rd_p2'))).toBe(false);
      if (autoDimOn) {
        expect((solved.constraints ?? []).some((c) => c.kind === 'horizontalDist' && c.targetValue === 100)).toBe(true);
      }
    }

    // 117. Round 32: Signed direct distance (`-10`) on LINE/PLINE, short positive PLINE (`0.00005`), and PLINE typed-distance priority with ambient start offset!
    for (const cmd of ['LINE', 'PLINE'] as const) {
      for (const autoDimOn of [true, false]) {
        const negDoc = createBlankDocument();
        negDoc.settings.inferConstraints = true;
        negDoc.settings.autoDimConstraints = autoDimOn;
        negDoc.entities = [
          { ...base, id: 'neg_p0', type: 'point', position: pt(0, 0) },
          { ...base, id: 'neg_p1', type: 'point', position: pt(-10.0005, 0) },
        ];
        negDoc.constraints = [
          { id: 'neg_f0', category: 'geometric', kind: 'fix', entityIds: ['neg_p0'] },
          { id: 'neg_f1', category: 'geometric', kind: 'fix', entityIds: ['neg_p1'] },
        ];
        let st = startCommand(cmd, negDoc, new Set()).nextState!;
        st = handleCommandPoint(st, pt(0, 0), negDoc, 0.5).nextState!;
        const r = handleCommandInput(st, '-10', negDoc, pt(10, 0), 0.5);
        const committed =
          cmd === 'LINE'
            ? r.docPatch!(negDoc)
            : handleCommandInput(r.nextState!, '', negDoc, pt(10, 0), 0.5).docPatch!(negDoc);
        const solved = solveConstraintsSafe(committed).doc;
        if (cmd === 'LINE') {
          const ln = solved.entities.find((e): e is LineEntity => e.type === 'line')!;
          expect(ln.p2.x).toBeCloseTo(-10, 6);
        } else {
          const pl = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
          expect(pl.vertices[1].x).toBeCloseTo(-10, 6);
        }
      }
    }
    // Short positive PLINE direct distance `0.00005` near fixed `(0.00006, 0)`
    for (const autoDimOn of [true, false]) {
      const shDoc = createBlankDocument();
      shDoc.settings.inferConstraints = true;
      shDoc.settings.autoDimConstraints = autoDimOn;
      shDoc.entities = [
        { ...base, id: 'sh_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'sh_p1', type: 'point', position: pt(0.00006, 0) },
      ];
      shDoc.constraints = [
        { id: 'sh_f0', category: 'geometric', kind: 'fix', entityIds: ['sh_p0'] },
        { id: 'sh_f1', category: 'geometric', kind: 'fix', entityIds: ['sh_p1'] },
      ];
      let st = startCommand('PLINE', shDoc, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), shDoc, 0.5).nextState!;
      st = handleCommandInput(st, '0.00005', shDoc, pt(1, 0), 0.5).nextState!;
      const committed = handleCommandInput(st, '', shDoc, pt(1, 0), 0.5).docPatch!(shDoc);
      const solved = solveConstraintsSafe(committed).doc;
      const pl = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(Math.hypot(pl.vertices[1].x - pl.vertices[0].x, pl.vertices[1].y - pl.vertices[0].y)).toBeCloseTo(0.00005, 7);
    }
    // PLINE typed-distance priority with ambient start offset matches LINE 1:1
    const prioDoc = createBlankDocument();
    prioDoc.settings.inferConstraints = true;
    prioDoc.settings.autoDimConstraints = true;
    prioDoc.entities = [
      { ...base, id: 'pr_p0', type: 'point', position: pt(0.0005, 0) },
      { ...base, id: 'pr_p1', type: 'point', position: pt(10, 0) },
    ];
    prioDoc.constraints = [
      { id: 'pr_f0', category: 'geometric', kind: 'fix', entityIds: ['pr_p0'] },
      { id: 'pr_f1', category: 'geometric', kind: 'fix', entityIds: ['pr_p1'] },
    ];
    let prSt = startCommand('PLINE', prioDoc, new Set()).nextState!;
    prSt = handleCommandPoint(prSt, pt(0, 0), prioDoc, 0.5).nextState!;
    prSt = handleCommandInput(prSt, '10', prioDoc, pt(10, 0), 0.5).nextState!;
    const prSolved = solveConstraintsSafe(handleCommandInput(prSt, '', prioDoc, pt(10, 0), 0.5).docPatch!(prioDoc)).doc;
    const prPl = prSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(Math.hypot(prPl.vertices[1].x - prPl.vertices[0].x, prPl.vertices[1].y - prPl.vertices[0].y)).toBeCloseTo(10, 6);

    // 118. Round 32: ARC 3P explicit start snap at `(-5,0)` beats ambient final coincidence at `(5.0005,0)` even when arc endpoints reverse, AND preview matches commit!
    const a3pPrioDoc = createBlankDocument();
    a3pPrioDoc.settings.inferConstraints = true;
    a3pPrioDoc.entities = [
      { ...base, id: 'ap_p0', type: 'point', position: pt(-5, 0) },
      { ...base, id: 'ap_p2', type: 'point', position: pt(5.0005, 0) },
    ];
    a3pPrioDoc.constraints = [
      { id: 'ap_f0', category: 'geometric', kind: 'fix', entityIds: ['ap_p0'] },
      { id: 'ap_f2', category: 'geometric', kind: 'fix', entityIds: ['ap_p2'] },
    ];
    const startSnapA3 = { kind: 'node' as const, point: pt(-5, 0), label: 'Node', guides: [], entityId: 'ap_p0', pointIndex: 0 };
    const a3Prev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: '3P',
      commandPoints: [pt(-5, 0), pt(0, 5)],
      basePoint: pt(0, 5),
      cursorWorld: pt(5, 0),
      snap: null,
      startSnap: startSnapA3,
      doc: a3pPrioDoc,
      zoom: 2,
    });
    expect(a3Prev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'ap_p2')).toBe(false);
    let a3St = startCommand('ARC', a3pPrioDoc, new Set()).nextState!;
    a3St = handleCommandPoint(a3St, pt(-5, 0), a3pPrioDoc, 0.5, { endSnap: startSnapA3 }).nextState!;
    a3St = handleCommandPoint(a3St, pt(0, 5), a3pPrioDoc, 0.5).nextState!;
    const a3After = handleCommandPoint(a3St, pt(5, 0), a3pPrioDoc, 0.5).docPatch!(a3pPrioDoc);
    const a3Solved = solveConstraintsSafe(a3After).doc;
    const a3Arc = a3Solved.entities.find((e): e is ArcEntity => e.type === 'arc')!;
    const a3Ends = arcEndpoints(a3Arc);
    expect(Math.min(dist(a3Ends.start, pt(-5, 0)), dist(a3Ends.end, pt(-5, 0)))).toBeLessThan(1e-6);
    expect((a3Solved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('ap_p0'))).toBe(true);
    expect((a3Solved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('ap_p2'))).toBe(false);

    // 119. Round 32: ARC CSA/CSL/SCA/SCL derived endpoint never binds ambient fixed point `(0, 10.0005)` and keeps center `(0,0)` & start `(10,0)` exact!
    const csaDoc = createBlankDocument();
    csaDoc.settings.inferConstraints = true;
    csaDoc.entities = [{ ...base, id: 'csa_pend', type: 'point', position: pt(0, 10.0005) }];
    csaDoc.constraints = [{ id: 'csa_f', category: 'geometric', kind: 'fix', entityIds: ['csa_pend'] }];
    let csaSt = startCommand('ARC', csaDoc, new Set()).nextState!;
    csaSt = handleCommandInput(csaSt, 'CSA', csaDoc, pt(0, 0), 0.5).nextState!;
    csaSt = handleCommandPoint(csaSt, pt(0, 0), csaDoc, 0.5).nextState!;
    csaSt = handleCommandPoint(csaSt, pt(10, 0), csaDoc, 0.5).nextState!;
    const csaAfter = handleCommandInput(csaSt, '90', csaDoc, pt(0, 10), 0.5).docPatch!(csaDoc);
    const csaSolved = solveConstraintsSafe(csaAfter).doc;
    const csaArc = csaSolved.entities.find((e): e is ArcEntity => e.type === 'arc')!;
    expect(csaArc.center.x).toBeCloseTo(0, 6);
    expect(csaArc.center.y).toBeCloseTo(0, 6);
    expect((csaSolved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('csa_pend'))).toBe(false);

    // 120. Round 32: `solveGripPreviewComponent` (live grip preview in CadCanvas) compacts 100k-vertex constrained polylines (<80ms, down from 7.2s) and matches commit 1:1!
    const mkGripPoly = (vCount: number): PolylineEntity => ({
      ...base,
      id: 'gp_poly',
      type: 'polyline',
      vertices: Array.from({ length: vCount }, (_, k) => ({ x: k * 10, y: 0 })),
      closed: false,
    });
    const bigGripPoly = mkGripPoly(100000);
    const mkGripDoc = (poly: PolylineEntity) => {
      const d = createBlankDocument();
      const dragLn: LineEntity = { ...base, id: 'gp_ln', type: 'line', p1: pt(0, 0), p2: pt(0, 50) };
      const fixPt = { ...base, id: 'gp_fix', type: 'point' as const, position: pt(100, 0) };
      d.entities = [poly, dragLn, fixPt];
      d.constraints = [
        { id: 'gp_f', category: 'geometric', kind: 'fix', entityIds: ['gp_fix'] },
        { id: 'gp_c_end', category: 'geometric', kind: 'coincident', entityIds: ['gp_fix', 'gp_poly'], pointIndices: [0, 10] },
        { id: 'gp_c_ln', category: 'geometric', kind: 'coincident', entityIds: ['gp_ln', 'gp_poly'], pointIndices: [0, 0] },
        ...Array.from({ length: 10 }, (_, k) => ({
          id: `gp_h_${k}`,
          category: 'geometric' as const,
          kind: 'horizontal' as const,
          entityIds: ['gp_poly'],
          pointIndices: [k, k + 1],
        })),
      ];
      return { d, dragLn };
    };
    const gripTiming = expectGrowthUnder(
      'R32 cold grip preview (line dragged on a compacted n-vertex polyline)',
      [25_000, 100_000],
      (n) => mkGripDoc(n === 100000 ? { ...bigGripPoly, vertices: bigGripPoly.vertices.slice() } : mkGripPoly(n)),
      ({ d, dragLn }) => solveGripPreviewComponent(d, dragLn, { ...dragLn, p1: pt(0, 5) }),
      SUBLINEAR_LIMIT,
    );
    const gripPrevEnts = gripTiming.result;
    expect(gripPrevEnts.length).toBeGreaterThan(0);

    // Converging 100k-vertex polyline drag with 40 consecutive horizontal edges: live preview matches commit 1:1 in milliseconds!
    const free100kDoc = createBlankDocument();
    free100kDoc.entities = [bigGripPoly];
    free100kDoc.constraints = Array.from({ length: 40 }, (_, k) => ({
      id: `f40_h_${k}`,
      category: 'geometric' as const,
      kind: 'horizontal' as const,
      entityIds: ['gp_poly'],
      pointIndices: [k, k + 1],
    }));
    const movedPoly: PolylineEntity = {
      ...bigGripPoly,
      vertices: [{ x: 0, y: 1 }, ...bigGripPoly.vertices.slice(1)],
    };
    const mkFreeDrag = (n: number) => {
      const poly = n === 100000 ? { ...bigGripPoly, vertices: bigGripPoly.vertices.slice() } : mkGripPoly(n);
      const d = { ...freshDoc(free100kDoc), entities: [poly] };
      return { d, poly, moved: { ...poly, vertices: [{ x: 0, y: 1 }, ...poly.vertices.slice(1)] } };
    };
    const dragFree = ({ d, poly, moved }: ReturnType<typeof mkFreeDrag>) => solveGripPreviewComponent(d, poly, moved);
    const freePrev = runOnce(() => mkFreeDrag(100000), dragFree).result;
    expectGrowthUnder('R32 cold grip preview, n-vertex polyline with 40 horizontal edges', [25_000, 100_000], mkFreeDrag, dragFree);
    const freeCommit = solveConstraintsSafe(
      { ...free100kDoc, entities: [movedPoly] },
      { priorityEntityIds: new Set(['gp_poly']) },
    );
    expect(freeCommit.rolledBack).toBe(false);
    const prevPoly = freePrev.find((e): e is PolylineEntity => e.id === 'gp_poly')!;
    const commitPoly = freeCommit.doc.entities.find((e): e is PolylineEntity => e.id === 'gp_poly')!;
    expect(prevPoly.vertices[40].y).toBeCloseTo(commitPoly.vertices[40].y, 6);
    expect(prevPoly.vertices[40].y).toBeCloseTo(1, 5);
  });

  it('Round 33 regressions: rollback guard on satisfied grip drag, unindexed 100k compaction, LINE/PLINE Close & FROM/M2P exactness, typed RECTANG/start/PLINE-interior parity, DYNMODE angle-only, zero-rounded Auto-Dim, and ARC step-2 parity', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 121. Round 33 (GPT P1 #1): Failed grip drag on an already-satisfied 11-vertex H-polyline holds `target` instead of committing/previewing constraint violation!
    const satDoc = createBlankDocument();
    const satPoly: PolylineEntity = {
      ...base,
      id: 'sat_poly',
      type: 'polyline',
      vertices: Array.from({ length: 11 }, (_, k) => ({ x: k * 10, y: 0 })),
      closed: false,
    };
    const satLn: LineEntity = { ...base, id: 'sat_ln', type: 'line', p1: pt(0, 0), p2: pt(0, 50) };
    const satFix = { ...base, id: 'sat_fix', type: 'point' as const, position: pt(100, 0) };
    satDoc.entities = [satPoly, satLn, satFix];
    satDoc.constraints = [
      { id: 'sf_0', category: 'geometric', kind: 'fix', entityIds: ['sat_fix'] },
      { id: 'sf_c1', category: 'geometric', kind: 'coincident', entityIds: ['sat_fix', 'sat_poly'], pointIndices: [0, 10] },
      { id: 'sf_c0', category: 'geometric', kind: 'coincident', entityIds: ['sat_ln', 'sat_poly'], pointIndices: [0, 0] },
      ...Array.from({ length: 10 }, (_, k) => ({
        id: `sf_h_${k}`,
        category: 'geometric' as const,
        kind: 'horizontal' as const,
        entityIds: ['sat_poly'],
        pointIndices: [k, k + 1],
      })),
    ];
    expect(isComponentCurrentlySatisfied(satDoc, ['sat_ln'])).toBe(true);
    const satMovedLn: LineEntity = { ...satLn, p1: pt(0, 5) };
    const satPrev = solveGripPreviewComponent(satDoc, satLn, satMovedLn);
    const satPrevLn = satPrev.find((e): e is LineEntity => e.id === 'sat_ln')!;
    expect(satPrevLn.p1.y).toBeCloseTo(0, 6);

    // 122. Round 33 (GPT P1 #2 + Gemini P2-3): LINE Close, PLINE Close (typed vertices), FROM, and M2P never rewrite exact slopes to Horizontal/Vertical!
    const closeDoc = createBlankDocument();
    closeDoc.settings.inferConstraints = true;
    let lcSt = startCommand('LINE', closeDoc, new Set()).nextState!;
    lcSt = handleCommandInput(lcSt, '0,0', closeDoc, pt(0, 0), 0.5).nextState!;
    let curDoc = closeDoc;
    for (const inp of ['2000,300', '1000,0.5']) {
      const r = handleCommandInput(lcSt, inp, curDoc, pt(0, 0), 0.5);
      if (r.docPatch) curDoc = solveConstraintsSafe(r.docPatch(curDoc)).doc;
      lcSt = r.nextState!;
    }
    const lcFinal = solveConstraintsSafe(handleCommandInput(lcSt, 'C', curDoc, pt(0, 0), 0.5).docPatch!(curDoc)).doc;
    const lcLines = lcFinal.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(lcLines[lcLines.length - 1].p1.y).toBeCloseTo(0.5, 6);
    expect(lcLines[lcLines.length - 1].p2.y).toBeCloseTo(0, 6);

    // FROM `@1000,0.5` & M2P `1000,0` + `1000,1` on LINE
    const modDoc = createBlankDocument();
    modDoc.settings.inferConstraints = true;
    let fSt = startCommand('LINE', modDoc, new Set()).nextState!;
    fSt = handleCommandInput(fSt, '0,0', modDoc, pt(0, 0), 0.5).nextState!;
    fSt = handleCommandInput(fSt, 'FROM', modDoc, pt(0, 0), 0.5).nextState!;
    fSt = handleCommandInput(fSt, '0,0', modDoc, pt(0, 0), 0.5).nextState!;
    const fAfter = solveConstraintsSafe(handleCommandInput(fSt, '@1000,0.5', modDoc, pt(0, 0), 0.5).docPatch!(modDoc)).doc;
    expect((fAfter.entities[0] as LineEntity).p2.y).toBeCloseTo(0.5, 6);

    let mSt = startCommand('LINE', modDoc, new Set()).nextState!;
    mSt = handleCommandInput(mSt, '0,0', modDoc, pt(0, 0), 0.5).nextState!;
    mSt = handleCommandInput(mSt, 'M2P', modDoc, pt(0, 0), 0.5).nextState!;
    mSt = handleCommandInput(mSt, '1000,0', modDoc, pt(0, 0), 0.5).nextState!;
    const mAfter = solveConstraintsSafe(handleCommandInput(mSt, '1000,1', modDoc, pt(0, 0), 0.5).docPatch!(modDoc)).doc;
    expect((mAfter.entities[0] as LineEntity).p2.y).toBeCloseTo(0.5, 6);

    // PLINE Close with typed Cartesian vertices `0,0 -> 10,0 -> 10,10 -> 0.005,10 -> C` preserves x=0.005!
    const pcDoc = createBlankDocument();
    pcDoc.settings.inferConstraints = true;
    pcDoc.entities = [{ ...base, id: 'pc_f0', type: 'point', position: pt(0, 0) }];
    pcDoc.constraints = [{ id: 'pc_fix', category: 'geometric', kind: 'fix', entityIds: ['pc_f0'] }];
    let pcSt = startCommand('PLINE', pcDoc, new Set()).nextState!;
    for (const inp of ['0,0', '10,0', '10,10', '0.005,10']) {
      pcSt = handleCommandInput(pcSt, inp, pcDoc, pt(0, 0), 0.5).nextState!;
    }
    const pcSolved = solveConstraintsSafe(handleCommandInput(pcSt, 'C', pcDoc, pt(0, 0), 0.5).docPatch!(pcDoc)).doc;
    const pcPl = pcSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(pcPl.vertices[3].x).toBeCloseTo(0.005, 6);

    // 123. Round 33 (GPT P1 #3): Unindexed `coincident` (no `pointIndices`) on a 100k-vertex polyline compacts cleanly (<100ms vs 10s)!
    const mkUnidxDoc = (n: number) => {
      const unidx100k = createBlankDocument();
      const uPoly: PolylineEntity = {
        ...base,
        id: 'u100k_poly',
        type: 'polyline',
        vertices: Array.from({ length: n }, (_, k) => ({ x: k * 10, y: 0 })),
        closed: false,
      };
      const uLn: LineEntity = { ...base, id: 'u100k_ln', type: 'line', p1: pt(0, 0), p2: pt(0, 50) };
      const uFix = { ...base, id: 'u100k_fix', type: 'point' as const, position: pt(100, 0) };
      unidx100k.entities = [uPoly, uLn, uFix];
      unidx100k.constraints = [
        { id: 'u_f', category: 'geometric', kind: 'fix', entityIds: ['u100k_fix'] },
        { id: 'u_ce', category: 'geometric', kind: 'coincident', entityIds: ['u100k_fix', 'u100k_poly'], pointIndices: [0, 10] },
        // Deliberately omit `pointIndices`!
        { id: 'u_cl', category: 'geometric', kind: 'coincident', entityIds: ['u100k_ln', 'u100k_poly'] },
        ...Array.from({ length: 10 }, (_, k) => ({
          id: `u_h_${k}`,
          category: 'geometric' as const,
          kind: 'horizontal' as const,
          entityIds: ['u100k_poly'],
          pointIndices: [k, k + 1],
        })),
      ];
      return { d: unidx100k, ln: uLn };
    };
    const dragUnidx = ({ d, ln }: ReturnType<typeof mkUnidxDoc>) => solveGripPreviewComponent(d, ln, { ...ln, p1: pt(0, 5) });
    const uPrev = runOnce(() => mkUnidxDoc(100000), dragUnidx).result;
    // Cold unindexed resolution reads the polyline once O(N), then compacts so the iterative solver runs in O(1)
    // (total <= 15 ops/vertex, ratio < 4.0; losing compaction blows up total work by >30x).
    const r33Work = expectWorkGrowth({
      label: 'R33 cold grip preview, unindexed coincident on an n-vertex polyline',
      sizes: [25_000, 100_000],
      prepare: mkUnidxDoc,
      measure: (input) => {
        resetVertexMatchWorkSteps();
        return dragUnidx(input);
      },
      readExtraSteps: getLastVertexMatchWorkSteps,
      maxRatio: 4.0,
    });
    expect(r33Work.big.total).toBeLessThanOrEqual(100_000 * 15);
    expect((uPrev.find((e) => e.id === 'u100k_ln') as LineEntity).p1.y).toBeCloseTo(0, 6);

    // 124. Round 33 (Claude P2-1 + Gemini P2-1): Typed `RECTANG 0,0 -> @100,50` ignores ambient fixed `(100.0005, 50)` (Auto-Dim ON & OFF)!
    for (const autoDimOn of [true, false]) {
      const trDoc = createBlankDocument();
      trDoc.settings.inferConstraints = true;
      trDoc.settings.autoDimConstraints = autoDimOn;
      trDoc.entities = [
        { ...base, id: 'tr_p0', type: 'point', position: pt(0, 0) },
        { ...base, id: 'tr_p2', type: 'point', position: pt(100.0005, 50) },
      ];
      trDoc.constraints = [
        { id: 'tr_f0', category: 'geometric', kind: 'fix', entityIds: ['tr_p0'] },
        { id: 'tr_f2', category: 'geometric', kind: 'fix', entityIds: ['tr_p2'] },
      ];
      let st = startCommand('RECTANG', trDoc, new Set()).nextState!;
      st = handleCommandInput(st, '0,0', trDoc, pt(0, 0), 0.5).nextState!;
      const solved = solveConstraintsSafe(handleCommandInput(st, '@100,50', trDoc, pt(100, 50), 0.5).docPatch!(trDoc)).doc;
      const rect = solved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(Math.abs(rect.vertices[1].x - rect.vertices[0].x)).toBeCloseTo(100, 6);
      expect((solved.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('tr_p2'))).toBe(false);
      if (autoDimOn) {
        expect((solved.constraints ?? []).some((c) => c.kind === 'horizontalDist' && c.targetValue === 100)).toBe(true);
      }
    }

    // 125. Round 33 (Claude P2-2 + Gemini P2-1): Typed first point `0,0` on LINE & CIRCLE stays at `(0,0)` despite fixed `(0.0005, 0)`!
    const fpDoc = createBlankDocument();
    fpDoc.settings.inferConstraints = true;
    fpDoc.entities = [{ ...base, id: 'fp_p0', type: 'point', position: pt(0.0005, 0) }];
    fpDoc.constraints = [{ id: 'fp_f0', category: 'geometric', kind: 'fix', entityIds: ['fp_p0'] }];
    let fpL = startCommand('LINE', fpDoc, new Set()).nextState!;
    fpL = handleCommandInput(fpL, '0,0', fpDoc, pt(0, 0), 0.5).nextState!;
    const fpLSolved = solveConstraintsSafe(handleCommandInput(fpL, '@100,0', fpDoc, pt(100, 0), 0.5).docPatch!(fpDoc)).doc;
    expect((fpLSolved.entities.find((e) => e.type === 'line') as LineEntity).p1.x).toBeCloseTo(0, 6);

    let fpC = startCommand('CIRCLE', fpDoc, new Set()).nextState!;
    fpC = handleCommandInput(fpC, '0,0', fpDoc, pt(0, 0), 0.5).nextState!;
    const fpCSolved = solveConstraintsSafe(handleCommandInput(fpC, '10', fpDoc, pt(10, 0), 0.5).docPatch!(fpDoc)).doc;
    expect((fpCSolved.entities.find((e) => e.type === 'circle') as CircleEntity).center.x).toBeCloseTo(0, 6);

    // 126. Round 33 (Claude P2-3): Dynamic Input angle-only (`skipAutoDimLength`) locks ONLY angle (not raw cursor length), and both-blank locks neither!
    const dynDoc = createBlankDocument();
    dynDoc.settings.inferConstraints = true;
    dynDoc.settings.autoDimConstraints = true;
    let dSt = startCommand('LINE', dynDoc, new Set()).nextState!;
    dSt = handleCommandInput(dSt, '0,0', dynDoc, pt(0, 0), 0.5).nextState!;
    const angOnlyDoc = handleCommandInput(dSt, '@137.28459213<30', dynDoc, pt(100, 50), 0.5, undefined, {
      skipAutoDimLength: true,
    }).docPatch!(dynDoc);
    expect((angOnlyDoc.constraints ?? []).some((c) => c.kind === 'angle' && c.targetValue === 30)).toBe(true);
    expect((angOnlyDoc.constraints ?? []).some((c) => c.kind === 'distance')).toBe(false);

    const blankBothDoc = handleCommandInput(dSt, '@137.28459213<30', dynDoc, pt(100, 50), 0.5, undefined, {
      skipAutoDimLength: true,
      skipAutoDimAngle: true,
    }).docPatch!(dynDoc);
    expect((blankBothDoc.constraints ?? []).some((c) => c.kind === 'distance' || c.kind === 'angle')).toBe(false);

    // 127. Round 33 (Claude P2-4 + GPT P2 #2): Typed PLINE interior vertex attaches exact endpoint coincidence, and tiny CIRCLE `4e-7` never saves zero driving radius!
    const intDoc = createBlankDocument();
    intDoc.settings.inferConstraints = true;
    intDoc.entities = [{ ...base, id: 'int_x', type: 'line', p1: pt(100, 0), p2: pt(100, -50) }];
    let ipSt = startCommand('PLINE', intDoc, new Set()).nextState!;
    ipSt = handleCommandInput(ipSt, '0,0', intDoc, pt(0, 0), 0.5).nextState!;
    ipSt = handleCommandInput(ipSt, '100,0', intDoc, pt(100, 0), 0.5).nextState!;
    ipSt = handleCommandInput(ipSt, '@0,100', intDoc, pt(100, 100), 0.5).nextState!;
    const ipAfter = handleCommandInput(ipSt, '', intDoc, pt(100, 100), 0.5).docPatch!(intDoc);
    expect((ipAfter.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('int_x'))).toBe(true);

    const tinyCDoc = createBlankDocument();
    tinyCDoc.settings.inferConstraints = true;
    tinyCDoc.settings.autoDimConstraints = true;
    let tcSt = startCommand('CIRCLE', tinyCDoc, new Set()).nextState!;
    tcSt = handleCommandInput(tcSt, '0,0', tinyCDoc, pt(0, 0), 0.5).nextState!;
    const tcAfter = handleCommandInput(tcSt, '0.0000004', tinyCDoc, pt(1, 0), 0.5).docPatch!(tinyCDoc);
    expect((tcAfter.constraints ?? []).some((c) => c.kind === 'radius')).toBe(false);

    // 128. Round 33 (GPT P2 #1 + Gemini P2-2): ARC 3P 1-hop fixed start preview matches commit, CW ambient-both keeps clicked start, and ARC CSE fixed concentric center matches commit!
    const a1HopDoc = createBlankDocument();
    a1HopDoc.settings.inferConstraints = true;
    a1HopDoc.entities = [
      { ...base, id: 'a1_fix', type: 'point', position: pt(-5, 0) },
      { ...base, id: 'a1_p0', type: 'point', position: pt(-5, 0) },
      { ...base, id: 'a1_pend', type: 'point', position: pt(5.0005, 0) },
    ];
    a1HopDoc.constraints = [
      { id: 'a1_f0', category: 'geometric', kind: 'fix', entityIds: ['a1_fix'] },
      { id: 'a1_fe', category: 'geometric', kind: 'fix', entityIds: ['a1_pend'] },
      { id: 'a1_c0', category: 'geometric', kind: 'coincident', entityIds: ['a1_fix', 'a1_p0'], pointIndices: [0, 0] },
    ];
    const a1Prev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: '3P',
      commandPoints: [pt(-5, 0), pt(0, 5)],
      basePoint: pt(0, 5),
      cursorWorld: pt(5, 0),
      snap: null,
      startSnap: { kind: 'node', point: pt(-5, 0), label: 'Node', guides: [], entityId: 'a1_p0', pointIndex: 0 },
      doc: a1HopDoc,
      zoom: 2,
    });
    expect(a1Prev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'a1_pend')).toBe(false);

    // CW ambient-both ARC 3P: clicked start `(-5,0)` beats clicked end `(5,0)`!
    const cwAmbDoc = createBlankDocument();
    cwAmbDoc.settings.inferConstraints = true;
    cwAmbDoc.entities = [
      { ...base, id: 'cw_p0', type: 'point', position: pt(-5.0005, 0) },
      { ...base, id: 'cw_p2', type: 'point', position: pt(5.0005, 0) },
    ];
    cwAmbDoc.constraints = [
      { id: 'cw_f0', category: 'geometric', kind: 'fix', entityIds: ['cw_p0'] },
      { id: 'cw_f2', category: 'geometric', kind: 'fix', entityIds: ['cw_p2'] },
    ];
    let cwSt = startCommand('ARC', cwAmbDoc, new Set()).nextState!;
    cwSt = handleCommandPoint(cwSt, pt(-5, 0), cwAmbDoc, 0.5).nextState!;
    cwSt = handleCommandPoint(cwSt, pt(0, 5), cwAmbDoc, 0.5).nextState!;
    const cwAfter = handleCommandPoint(cwSt, pt(5, 0), cwAmbDoc, 0.5).docPatch!(cwAmbDoc);
    expect((cwAfter.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('cw_p0'))).toBe(true);
    expect((cwAfter.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('cw_p2'))).toBe(false);

    // ARC CSE with fixed concentric center omits incompatible ambient end in preview!
    const cseFixDoc = createBlankDocument();
    cseFixDoc.settings.inferConstraints = true;
    cseFixDoc.entities = [
      { ...base, id: 'cse_c0', type: 'circle', center: pt(0, 0), radius: 2 },
      { ...base, id: 'cse_pe', type: 'point', position: pt(0, 10.0005) },
    ];
    cseFixDoc.constraints = [
      { id: 'cse_fc', category: 'geometric', kind: 'fix', entityIds: ['cse_c0'] },
      { id: 'cse_fe', category: 'geometric', kind: 'fix', entityIds: ['cse_pe'] },
    ];
    const csePrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10.0005),
      snap: null,
      doc: cseFixDoc,
      zoom: 2,
    });
    expect(csePrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'cse_pe')).toBe(false);
  });

  it('Round 34 regressions: LINE typed angle vs fallback perp, script & multi-component rollback protection, ARC CSE/SCE preview parity, typed arc-vertex tolerance, cached unindexed 100k pair grip preview, and unconditional PLINE Close exact-axis', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 129. Round 34 (GPT P1 #1): LINE `@1000<135.05`, DYNMODE angle-only `135.05`, and near-perp Cartesian next to fixed 45° ref preserve 135.05° (never overwritten by fallback perpendicular)!
    const ref45Doc = createBlankDocument();
    ref45Doc.settings.inferConstraints = true;
    ref45Doc.settings.autoDimConstraints = true;
    ref45Doc.entities = [{ ...base, id: 'r45_ln', type: 'line', p1: pt(0, 0), p2: pt(100, 100) }];
    ref45Doc.constraints = [{ id: 'r45_f', category: 'geometric', kind: 'fix', entityIds: ['r45_ln'] }];

    let stPol = startCommand('LINE', ref45Doc, new Set()).nextState!;
    stPol = handleCommandInput(stPol, '0,0', ref45Doc, pt(0, 0), 0.5).nextState!;
    const polSolved = solveConstraintsSafe(
      handleCommandInput(stPol, '@1000<135.05', ref45Doc, pt(-707, 707), 0.5).docPatch!(ref45Doc),
    ).doc;
    const polLn = polSolved.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== 'r45_ln')!;
    const polAngDeg = ((angleOf(sub(polLn.p2, polLn.p1)) * RAD2DEG) % 360 + 360) % 360;
    expect(polAngDeg).toBeCloseTo(135.05, 4);
    expect((polSolved.constraints ?? []).some((c) => c.kind === 'perpendicular')).toBe(false);
    expect((polSolved.constraints ?? []).some((c) => c.kind === 'angle' && Math.abs((c.targetValue ?? 0) - 135.05) < 1e-4)).toBe(true);

    // DYNMODE angle-only `135.05`
    const dynAngSolved = solveConstraintsSafe(
      handleCommandInput(stPol, '@250<135.05', ref45Doc, pt(-177, 177), 0.5, undefined, {
        skipAutoDimLength: true,
      }).docPatch!(ref45Doc),
    ).doc;
    const dynLn = dynAngSolved.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== 'r45_ln')!;
    expect(((angleOf(sub(dynLn.p2, dynLn.p1)) * RAD2DEG) % 360 + 360) % 360).toBeCloseTo(135.05, 4);
    expect((dynAngSolved.constraints ?? []).some((c) => c.kind === 'perpendicular')).toBe(false);
    expect((dynAngSolved.constraints ?? []).some((c) => c.kind === 'angle')).toBe(true);

    // Near-perp typed Cartesian with Auto-Dim OFF
    const ref45NoDim = { ...ref45Doc, settings: { ...ref45Doc.settings, autoDimConstraints: false } };
    let stCart = startCommand('LINE', ref45NoDim, new Set()).nextState!;
    stCart = handleCommandInput(stCart, '0,0', ref45NoDim, pt(0, 0), 0.5).nextState!;
    const cartSolved = solveConstraintsSafe(
      handleCommandInput(stCart, '-1000,1000.5', ref45NoDim, pt(-1000, 1000.5), 0.5).docPatch!(ref45NoDim),
    ).doc;
    const cartLn = cartSolved.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== 'r45_ln')!;
    expect(cartLn.p2.x).toBeCloseTo(-1000, 6);
    expect(cartLn.p2.y).toBeCloseTo(1000.5, 6);
    expect((cartSolved.constraints ?? []).some((c) => c.kind === 'perpendicular')).toBe(false);

    // 130. Round 34 (GPT P1 #2 + Claude P2-1): Script (LISP entmod/MOVE + .scr MOVE/SAVE) AND multi-component rollback guard reject invalid edits on satisfied components!
    const scrSatDoc = createBlankDocument();
    const scrPoly: PolylineEntity = {
      ...base,
      id: 'sc_poly',
      type: 'polyline',
      vertices: Array.from({ length: 11 }, (_, k) => ({ x: k * 10, y: 0 })),
      closed: false,
    };
    const scrFix = { ...base, id: 'sc_fix', type: 'point' as const, position: pt(100, 0) };
    const scrLn: LineEntity = { ...base, id: 'sc_ln', type: 'line', p1: pt(0, 0), p2: pt(0, 50) };
    scrSatDoc.entities = [scrPoly, scrFix, scrLn];
    scrSatDoc.constraints = [
      { id: 'scf_0', category: 'geometric', kind: 'fix', entityIds: ['sc_fix'] },
      { id: 'scf_c1', category: 'geometric', kind: 'coincident', entityIds: ['sc_fix', 'sc_poly'], pointIndices: [0, 10] },
      { id: 'scf_c0', category: 'geometric', kind: 'coincident', entityIds: ['sc_ln', 'sc_poly'], pointIndices: [0, 0] },
      ...Array.from({ length: 10 }, (_, k) => ({
        id: `scf_h_${k}`,
        category: 'geometric' as const,
        kind: 'horizontal' as const,
        entityIds: ['sc_poly'],
        pointIndices: [k, k + 1],
      })),
    ];
    // LISP `entmod` & `(command "MOVE" ...)` must reject and keep sc_ln at y=0
    const lispEntmod = runAutoLisp(
      `(progn (setq e (entget (entlast))) (entmod (subst '(10 0.0 5.0 0.0) (assoc 10 e) e)))`,
      scrSatDoc,
    );
    expect((lispEntmod.doc.entities.find((e) => e.id === 'sc_ln') as LineEntity).p1.y).toBeCloseTo(0, 6);
    const lispMove = runAutoLisp(`(command "MOVE" (entlast) "" '(0 0) '(0 5))`, scrSatDoc);
    expect((lispMove.doc.entities.find((e) => e.id === 'sc_ln') as LineEntity).p1.y).toBeCloseTo(0, 6);

    // .scr `MOVE` + `SAVE` must reject the invalid move so saved snapshot keeps sc_ln at y=0
    const scrRes = runCadScript(['MOVE', '0,25', '', '0,0', '0,5', 'SAVE'].join('\n'), scrSatDoc);
    expect((scrRes.doc.entities.find((e) => e.id === 'sc_ln') as LineEntity).p1.y).toBeCloseTo(0, 6);
    const savedSnap = scrRes.requestedHostActions?.find((a) => a.action === 'save')?.doc;
    if (savedSnap) {
      expect((savedSnap.entities.find((e) => e.id === 'sc_ln') as LineEntity).p1.y).toBeCloseTo(0, 6);
    }

    // Multi-selection with a SECOND disconnected already-broken component must STILL reject the invalid move on the satisfied component!
    const brokenLn: LineEntity = { ...base, id: 'brk_ln', type: 'line', p1: pt(500, 0), p2: pt(510, 0) };
    const multiCompDoc = {
      ...scrSatDoc,
      entities: [...scrSatDoc.entities, brokenLn],
      constraints: [
        ...(scrSatDoc.constraints ?? []),
        { id: 'brk_f', category: 'geometric' as const, kind: 'fix' as const, entityIds: ['brk_ln'] },
        { id: 'brk_d', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['brk_ln'], targetValue: 20 },
      ],
    };
    const multiMovedDoc = {
      ...multiCompDoc,
      entities: multiCompDoc.entities.map((e) =>
        e.id === 'sc_ln'
          ? { ...e, p1: pt(0, 5), p2: pt(0, 55) }
          : e.id === 'brk_ln'
            ? { ...e, p1: pt(500, 5), p2: pt(510, 5) }
            : e,
      ),
    };
    expect(shouldRejectUnsatisfiedGeometryEdit(multiCompDoc, multiMovedDoc, new Set(['sc_ln', 'brk_ln']))).toBe(true);

    // 131. Round 34 (GPT P2 #1 + Gemini P2-1): ARC CSE/SCE step-2 preview matches commit across fixed-start, Ctrl-center, and single-axis concentric cases!
    const cseStartDoc = createBlankDocument();
    cseStartDoc.settings.inferConstraints = true;
    cseStartDoc.entities = [
      { ...base, id: 'cs_s', type: 'point', position: pt(10, 0) },
      { ...base, id: 'cs_e', type: 'point', position: pt(0, 10.0005) },
    ];
    cseStartDoc.constraints = [
      { id: 'cs_fs', category: 'geometric', kind: 'fix', entityIds: ['cs_s'] },
      { id: 'cs_fe', category: 'geometric', kind: 'fix', entityIds: ['cs_e'] },
    ];
    const cseStartPrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10.0005),
      snap: { kind: 'node', point: pt(0, 10.0005), label: 'Node', guides: [], entityId: 'cs_e', pointIndex: 0 },
      startSnap: { kind: 'node', point: pt(10, 0), label: 'Node', guides: [], entityId: 'cs_s', pointIndex: 0 },
      doc: cseStartDoc,
      zoom: 2,
    });
    expect(cseStartPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'cs_e')).toBe(false);

    // Ctrl-suppressed fixed concentric center -> end badge MUST still show (matching commit)!
    const cseCtrlDoc = createBlankDocument();
    cseCtrlDoc.settings.inferConstraints = true;
    cseCtrlDoc.entities = [
      { ...base, id: 'cc_c0', type: 'circle', center: pt(0, 0), radius: 2 },
      { ...base, id: 'cc_e', type: 'point', position: pt(0, 10.0005) },
    ];
    cseCtrlDoc.constraints = [
      { id: 'cc_fc', category: 'geometric', kind: 'fix', entityIds: ['cc_c0'] },
      { id: 'cc_fe', category: 'geometric', kind: 'fix', entityIds: ['cc_e'] },
    ];
    const cseCtrlPrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10.0005),
      snap: null,
      suppressedVertexIndices: [2],
      doc: cseCtrlDoc,
      zoom: 2,
    });
    expect(cseCtrlPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'cc_e')).toBe(true);

    // Single-axis concentric: c0 constrained horizontally (Y fixed, X free) -> omits end badge at (0, 10.0005); vertically (X fixed, Y free) -> keeps end badge!
    const singleAxisConc = (axisKind: 'horizontal' | 'vertical') => {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [
        { ...base, id: 'sa_c0', type: 'circle', center: pt(0, 0), radius: 2 },
        { ...base, id: 'sa_ref', type: 'point', position: axisKind === 'horizontal' ? pt(5, 0) : pt(0, 5) },
        { ...base, id: 'sa_pe', type: 'point', position: pt(0, 10.0005) },
      ];
      d.constraints = [
        { id: 'sa_fr', category: 'geometric', kind: 'fix', entityIds: ['sa_ref'] },
        { id: 'sa_fe', category: 'geometric', kind: 'fix', entityIds: ['sa_pe'] },
        { id: 'sa_ax', category: 'geometric', kind: axisKind, entityIds: ['sa_ref', 'sa_c0'], pointIndices: [0, 2] },
      ];
      return inferLiveDrawingConstraints({
        commandName: 'ARC',
        commandStep: 2,
        commandMode: 'CSE',
        commandPoints: [pt(0, 0), pt(10, 0)],
        basePoint: pt(0, 0),
        cursorWorld: pt(0, 10.0005),
        snap: null,
        doc: d,
        zoom: 2,
      });
    };
    expect(singleAxisConc('horizontal').inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'sa_pe')).toBe(false);
    expect(singleAxisConc('vertical').inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'sa_pe')).toBe(true);

    // 132. Round 34 (GPT P2 #2 + Gemini Nit #2): Typed PLINE Arc-mode final vertex & typed ARC 3P endpoints ignore ambient fixed point at `(100.0005, 0)`!
    const typedArcDoc = createBlankDocument();
    typedArcDoc.settings.inferConstraints = true;
    typedArcDoc.entities = [{ ...base, id: 'ta_f', type: 'point', position: pt(100.0005, 0) }];
    typedArcDoc.constraints = [{ id: 'ta_fix', category: 'geometric', kind: 'fix', entityIds: ['ta_f'] }];

    let paSt = startCommand('PLINE', typedArcDoc, new Set()).nextState!;
    paSt = handleCommandInput(paSt, '0,0', typedArcDoc, pt(0, 0), 0.5).nextState!;
    paSt = handleCommandInput(paSt, 'A', typedArcDoc, pt(50, 0), 0.5).nextState!;
    paSt = handleCommandInput(paSt, '100,0', typedArcDoc, pt(100, 0), 0.5).nextState!;
    const paSolved = solveConstraintsSafe(handleCommandInput(paSt, '', typedArcDoc, pt(100, 0), 0.5).docPatch!(typedArcDoc)).doc;
    const paPl = paSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(paPl.vertices[1].x).toBeCloseTo(100, 6);

    let taSt = startCommand('ARC', typedArcDoc, new Set()).nextState!;
    taSt = handleCommandInput(taSt, '0,0', typedArcDoc, pt(0, 0), 0.5).nextState!;
    taSt = handleCommandInput(taSt, '50,50', typedArcDoc, pt(50, 50), 0.5).nextState!;
    const taSolved = solveConstraintsSafe(handleCommandInput(taSt, '100,0', typedArcDoc, pt(100, 0), 0.5).docPatch!(typedArcDoc)).doc;
    const taArc = taSolved.entities.find((e): e is ArcEntity => e.type === 'arc')!;
    const taEnds = arcEndpoints(taArc);
    expect(Math.min(dist(taEnds.start, pt(0, 0)), dist(taEnds.end, pt(0, 0)))).toBeLessThan(1e-6);
    expect(Math.min(dist(taEnds.start, pt(100, 0)), dist(taEnds.end, pt(100, 0)))).toBeLessThan(1e-6);

    // 133. Round 34 (GPT P2 #4): Two 100k-vertex polylines joined by an unindexed `coincident` hit WeakMap cache on warm grip frames (<20ms per frame vs 80-104ms)!
    const twoPolyDoc = createBlankDocument();
    const p100a: PolylineEntity = {
      ...base,
      id: 'tp_a',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: k * 2, y: 0 })),
      closed: false,
    };
    const p100b: PolylineEntity = {
      ...base,
      id: 'tp_b',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: 0, y: k * 2 })),
      closed: false,
    };
    const tpLn: LineEntity = { ...base, id: 'tp_ln', type: 'line', p1: pt(0, 0), p2: pt(0, -20) };
    twoPolyDoc.entities = [p100a, p100b, tpLn];
    twoPolyDoc.constraints = [
      { id: 'tp_fb', category: 'geometric', kind: 'fix', entityIds: ['tp_b'] },
      { id: 'tp_cab', category: 'geometric', kind: 'coincident', entityIds: ['tp_a', 'tp_b'] },
      { id: 'tp_cln', category: 'geometric', kind: 'coincident', entityIds: ['tp_ln', 'tp_a'], pointIndices: [0, 0] },
    ];
    // Warm up frame 0 (builds WeakMap entry for unchanged (p100a, p100b) pair)
    solveGripPreviewComponent(twoPolyDoc, tpLn, { ...tpLn, p2: pt(5, -20) });
    // Warm on purpose: frames reuse twoPolyDoc after frame 0; a cold frame on a fresh copy must redo the pair search.
    let tpFrame = 1;
    expectWarmCheaperThanCold(
      '#133 grip frames, two 100,000-vertex polylines, warm vs cold',
      () => solveGripPreviewComponent(twoPolyDoc, tpLn, { ...tpLn, p2: pt(5 + (tpFrame++ % 5), -20) }),
      {
        prepare: () => {
          const d = freshDoc(twoPolyDoc);
          return { d, ln: d.entities.find((e): e is LineEntity => e.id === 'tp_ln')! };
        },
        measure: ({ d, ln }) => solveGripPreviewComponent(d, ln, { ...ln, p2: pt(6, -20) }),
      },
    );

    // 134. Round 34 (Gemini P2-3): PLINE Close unconditionally protects closing edge `(0.005,10)->(0,0)` even when vertices were clicked/DDE!
    const plCloseDoc = createBlankDocument();
    plCloseDoc.settings.inferConstraints = true;
    let plcSt = startCommand('PLINE', plCloseDoc, new Set()).nextState!;
    plcSt = handleCommandPoint(plcSt, pt(0, 0), plCloseDoc, 0.5).nextState!;
    plcSt = handleCommandPoint(plcSt, pt(10, 0), plCloseDoc, 0.5).nextState!;
    plcSt = handleCommandPoint(plcSt, pt(10, 10), plCloseDoc, 0.5).nextState!;
    plcSt = handleCommandPoint(plcSt, pt(0.005, 10), plCloseDoc, 0.5).nextState!;
    const plcSolved = solveConstraintsSafe(handleCommandInput(plcSt, 'C', plCloseDoc, pt(0, 0), 0.5).docPatch!(plCloseDoc)).doc;
    const plcEnt = plcSolved.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(plcEnt.vertices[3].x).toBeCloseTo(0.005, 6);
    expect((plcSolved.constraints ?? []).some((c) => c.kind === 'vertical' && c.pointIndices?.[0] === 3)).toBe(false);
  });

  it('Round 35 regressions: CIRCLE 2P/3P numeric direct-distance, mixed-selection healthy component merge on rollback, ARC CSE/SCE typed-center & explicit-end preview, ARC SCE rubber-band center, and 100k direct-vertex unindexed delta speed', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 135. Round 35 (Claude P1 + Gemini P2-1): CIRCLE 2P & 3P numeric direct distance (`50`) at step 1 never hijack into CR radius=50!
    const c23Doc = createBlankDocument();
    c23Doc.settings.inferConstraints = true;
    let c2St = startCommand('CIRCLE', c23Doc, new Set()).nextState!;
    c2St = handleCommandInput(c2St, '2P', c23Doc, pt(0, 0), 0.5).nextState!;
    c2St = handleCommandPoint(c2St, pt(0, 0), c23Doc, 0.5).nextState!;
    const c2After = handleCommandInput(c2St, '50', c23Doc, pt(100, 0), 0.5).docPatch!(c23Doc);
    const c2Circ = c2After.entities.find((e): e is CircleEntity => e.type === 'circle')!;
    expect(c2Circ.center.x).toBeCloseTo(25, 6);
    expect(c2Circ.radius).toBeCloseTo(25, 6);

    let c3St = startCommand('CIRCLE', c23Doc, new Set()).nextState!;
    c3St = handleCommandInput(c3St, '3P', c23Doc, pt(0, 0), 0.5).nextState!;
    c3St = handleCommandPoint(c3St, pt(0, 0), c23Doc, 0.5).nextState!;
    const c3Step2 = handleCommandInput(c3St, '50', c23Doc, pt(100, 0), 0.5);
    expect(c3Step2.docPatch).toBeUndefined();
    expect(c3Step2.nextState?.step).toBe(2);
    expect(c3Step2.nextState?.points[1].x).toBeCloseTo(50, 6);

    // 136. Round 35 (GPT P1 + Claude P2): Mixed-selection MOVE + SAVE touching a healthy satisfied component AND a disconnected already-broken component solves the healthy component cleanly!
    const mixMoveDoc = createBlankDocument();
    const healthyLn: LineEntity = { ...base, id: 'hm_ln', type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    const healthyFix = { ...base, id: 'hm_fix', type: 'point' as const, position: pt(0, 0) };
    const brokenLn2: LineEntity = { ...base, id: 'bm_ln', type: 'line', p1: pt(100, 0), p2: pt(110, 0) };
    mixMoveDoc.entities = [healthyLn, healthyFix, brokenLn2];
    mixMoveDoc.constraints = [
      { id: 'hm_f', category: 'geometric', kind: 'fix', entityIds: ['hm_fix'] },
      { id: 'hm_c', category: 'geometric', kind: 'coincident', entityIds: ['hm_fix', 'hm_ln'], pointIndices: [0, 0] },
      { id: 'bm_d1', category: 'dimensional', kind: 'distance', entityIds: ['bm_ln'], targetValue: 10 },
      { id: 'bm_d2', category: 'dimensional', kind: 'distance', entityIds: ['bm_ln'], targetValue: 20 },
    ];
    const mixScr = runCadScript(['MOVE', '5,0', '105,0', '', '0,0', '0,5', 'SAVE'].join('\n'), mixMoveDoc);
    const savedMixDoc = mixScr.requestedHostActions?.find((a) => a.action === 'save')?.doc ?? mixScr.doc;
    const savedHealthy = savedMixDoc.entities.find((e): e is LineEntity => e.id === 'hm_ln')!;
    const savedBroken = savedMixDoc.entities.find((e): e is LineEntity => e.id === 'bm_ln')!;
    expect(savedHealthy.p1.y).toBeCloseTo(0, 6);
    expect(savedHealthy.p2.y).toBeCloseTo(5, 6);
    expect(savedBroken.p1.y).toBeCloseTo(5, 6);

    // 137. Round 35 (GPT P2 #2 + Gemini P2-2): ARC CSE/SCE step-2 preview honors typed center (1e-6) AND explicit end snap over ambient start!
    const typedCenterDoc = createBlankDocument();
    typedCenterDoc.settings.inferConstraints = true;
    typedCenterDoc.entities = [
      { ...base, id: 'tc_c', type: 'circle', center: pt(0.0005, 0), radius: 2 },
      { ...base, id: 'tc_e', type: 'point', position: pt(0, 10) },
    ];
    typedCenterDoc.constraints = [
      { id: 'tc_fc', category: 'geometric', kind: 'fix', entityIds: ['tc_c'] },
      { id: 'tc_fe', category: 'geometric', kind: 'fix', entityIds: ['tc_e'] },
    ];
    const tcPrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10),
      snap: { kind: 'node', point: pt(0, 10), label: 'Node', guides: [], entityId: 'tc_e', pointIndex: 0 },
      centerWasTyped: true,
      startWasTyped: true,
      doc: typedCenterDoc,
      zoom: 2,
    });
    expect(tcPrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'tc_e')).toBe(true);

    // Explicit end snap beats ambient start in ARC CSE step-2 preview (Gemini P2-2)
    const expEndDoc = createBlankDocument();
    expEndDoc.settings.inferConstraints = true;
    expEndDoc.entities = [
      { ...base, id: 'ee_ps', type: 'point', position: pt(10.0005, 0) },
      { ...base, id: 'ee_pe', type: 'point', position: pt(0, 10) },
    ];
    expEndDoc.constraints = [
      { id: 'ee_fs', category: 'geometric', kind: 'fix', entityIds: ['ee_ps'] },
      { id: 'ee_fe', category: 'geometric', kind: 'fix', entityIds: ['ee_pe'] },
    ];
    const eePrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10),
      snap: { kind: 'node', point: pt(0, 10), label: 'Node', guides: [], entityId: 'ee_pe', pointIndex: 0 },
      startSnap: null,
      doc: expEndDoc,
      zoom: 2,
    });
    expect(eePrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'ee_pe')).toBe(true);

    // 138. Round 35 (GPT P2 #3): ARC SCE rubber-band preview uses center `(0,0)` (state.points[1]), matching commit 1:1!
    const sceDoc = createBlankDocument();
    let sceSt = startCommand('ARC', sceDoc, new Set()).nextState!;
    sceSt = handleCommandInput(sceSt, 'SCE', sceDoc, pt(0, 0), 0.5).nextState!;
    sceSt = handleCommandPoint(sceSt, pt(10, 0), sceDoc, 0.5).nextState!;
    sceSt = handleCommandPoint(sceSt, pt(0, 0), sceDoc, 0.5).nextState!;
    const scePrev = computeCommandPreview(sceSt, pt(0, 10), sceDoc);
    const sceArcPrev = scePrev.entities.find((e): e is ArcEntity => e.type === 'arc')!;
    expect(sceArcPrev.center.x).toBeCloseTo(0, 6);
    expect(sceArcPrev.center.y).toBeCloseTo(0, 6);
    expect(sceArcPrev.endAngle).toBeCloseTo(Math.PI / 2, 6);

    // 139. Round 35 (GPT P2 #4): Direct middle-vertex grip drag on a 100k-vertex polyline joined to a second 100k-vertex polyline by an unindexed coincidence runs in <20ms/frame!
    const dpDoc = createBlankDocument();
    const dpA: PolylineEntity = {
      ...base,
      id: 'dp_a',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: k * 2, y: 0 })),
      closed: false,
    };
    const dpB: PolylineEntity = {
      ...base,
      id: 'dp_b',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: 0, y: k * 2 })),
      closed: false,
    };
    dpDoc.entities = [dpA, dpB];
    dpDoc.constraints = [
      { id: 'dp_fb', category: 'geometric', kind: 'fix', entityIds: ['dp_b'] },
      { id: 'dp_cab', category: 'geometric', kind: 'coincident', entityIds: ['dp_a', 'dp_b'] },
    ];
    // Warm up frame 0 to cache `(dpA, dpB)` -> `[0, 0]`
    const mkMidMove = (dy: number): PolylineEntity => {
      const verts = dpA.vertices.slice();
      verts[50000] = { x: verts[50000].x, y: dy };
      return { ...dpA, vertices: verts };
    };
    solveGripPreviewComponent(dpDoc, dpA, mkMidMove(1));
    // Warm on purpose: frames reuse dpDoc after frame 0; a cold frame on a fresh copy must redo the pair search.
    let midFrame = 0;
    expectWarmCheaperThanCold(
      '#139 middle-vertex grip frames, 100,000-vertex polylines, warm vs cold',
      () => solveGripPreviewComponent(dpDoc, dpA, mkMidMove(2 + (midFrame++ % 5))),
      {
        prepare: () => {
          const d = freshDoc(dpDoc);
          const a = d.entities.find((e): e is PolylineEntity => e.id === 'dp_a')!;
          const verts = a.vertices.slice();
          verts[50000] = { x: verts[50000].x, y: 2 };
          return { d, a, moved: { ...a, vertices: verts } };
        },
        measure: ({ d, a, moved }) => solveGripPreviewComponent(d, a, moved),
      },
    );
  });

  it('Round 36 regressions: ARC SCA/CSA/SCL/CSL preview===commit, ARC CSE explicit centerSnap, typed start preview 1e-6 parity, 100k coincident-vertex drag speed, and O(N) 1000-component rollback merge', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
    };

    // 140. Round 36 (Claude P2-1 + GPT P2 #1): ARC SCA/CSA/SCL/CSL rubber-band preview matches committed arc 1:1!
    const arcModeDoc = createBlankDocument();
    const checkArcModePreviewParity = (mode: 'SCA' | 'CSA' | 'SCL' | 'CSL', p0: { x: number; y: number }, p1: { x: number; y: number }, cur: { x: number; y: number }) => {
      let st = startCommand('ARC', arcModeDoc, new Set()).nextState!;
      st = handleCommandInput(st, mode, arcModeDoc, pt(0, 0), 0.5).nextState!;
      st = handleCommandPoint(st, p0, arcModeDoc, 0.5).nextState!;
      st = handleCommandPoint(st, p1, arcModeDoc, 0.5).nextState!;
      const prevArc = computeCommandPreview(st, cur, arcModeDoc).entities.find((e): e is ArcEntity => e.type === 'arc')!;
      const commitArc = handleCommandPoint(st, cur, arcModeDoc, 0.5).docPatch!(arcModeDoc).entities.find(
        (e): e is ArcEntity => e.type === 'arc',
      )!;
      expect(prevArc.center.x).toBeCloseTo(commitArc.center.x, 6);
      expect(prevArc.center.y).toBeCloseTo(commitArc.center.y, 6);
      expect(prevArc.startAngle).toBeCloseTo(commitArc.startAngle, 6);
      expect(prevArc.endAngle).toBeCloseTo(commitArc.endAngle, 6);
    };
    checkArcModePreviewParity('SCA', pt(0, 10), pt(0, 0), pt(10, 0));
    checkArcModePreviewParity('CSA', pt(0, 0), pt(0, 10), pt(10, 0));
    checkArcModePreviewParity('SCL', pt(10, 0), pt(0, 0), pt(10, 10));
    checkArcModePreviewParity('CSL', pt(0, 0), pt(10, 0), pt(10, 10));

    // 141. Round 36 (GPT P2 #2): ARC CSE explicit centerSnap onto a fixed circle sharing center with a free circle honors centerSnap!
    const dualCseDoc = createBlankDocument();
    dualCseDoc.settings.inferConstraints = true;
    dualCseDoc.entities = [
      { ...base, id: 'dc_fix', type: 'circle', center: pt(0, 0), radius: 3 },
      { ...base, id: 'dc_free', type: 'circle', center: pt(0, 0), radius: 2 },
      { ...base, id: 'dc_pe', type: 'point', position: pt(0, 10.0005) },
    ];
    dualCseDoc.constraints = [
      { id: 'dc_f1', category: 'geometric', kind: 'fix', entityIds: ['dc_fix'] },
      { id: 'dc_f2', category: 'geometric', kind: 'fix', entityIds: ['dc_pe'] },
    ];
    const dualCsePrev = inferLiveDrawingConstraints({
      commandName: 'ARC',
      commandStep: 2,
      commandMode: 'CSE',
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(0, 10.0005),
      snap: { kind: 'node', point: pt(0, 10.0005), label: 'Node', guides: [], entityId: 'dc_pe', pointIndex: 0 },
      centerSnap: { kind: 'center', point: pt(0, 0), label: 'Center', guides: [], entityId: 'dc_fix', pointIndex: 2 },
      doc: dualCseDoc,
      zoom: 2,
    });
    expect(dualCsePrev.inferred.some((p) => p.kind === 'coincident' && p.targetEntityId === 'dc_pe')).toBe(false);

    // 142. Round 36 (GPT P2 #3 + Gemini P2-1): Typed start `0,0` omits `0.0005`-offset Concentric/Coincident badges in CIRCLE, LINE, and RECTANG step-1 previews!
    const tsDoc = createBlankDocument();
    tsDoc.settings.inferConstraints = true;
    tsDoc.entities = [
      { ...base, id: 'ts_c', type: 'circle', center: pt(0.0005, 0), radius: 5 },
      { ...base, id: 'ts_p', type: 'point', position: pt(0.0005, 0) },
    ];
    const tsCircPrev = inferLiveDrawingConstraints({
      commandName: 'CIRCLE',
      commandStep: 1,
      commandMode: 'CR',
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0),
      snap: null,
      startWasTyped: true,
      doc: tsDoc,
      zoom: 2,
    });
    expect(tsCircPrev.inferred.some((p) => p.kind === 'concentric' || p.kind === 'coincident')).toBe(false);

    const tsLinePrev = inferLiveDrawingConstraints({
      commandName: 'LINE',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 0),
      snap: null,
      startWasTyped: true,
      doc: tsDoc,
      zoom: 2,
    });
    expect(tsLinePrev.inferred.some((p) => p.kind === 'coincident')).toBe(false);

    const tsRectPrev = inferLiveDrawingConstraints({
      commandName: 'RECTANG',
      commandStep: 1,
      commandPoints: [pt(0, 0)],
      basePoint: pt(0, 0),
      cursorWorld: pt(10, 10),
      snap: null,
      startWasTyped: true,
      doc: tsDoc,
      zoom: 2,
    });
    expect(tsRectPrev.inferred.some((p) => p.kind === 'coincident')).toBe(false);

    // 143. Round 36 (GPT P2 #4): Dragging the coincident vertex itself (`50000`) on a 100k-vertex unindexed polyline pair runs in <25ms/frame!
    const cvDoc = createBlankDocument();
    const cvH: PolylineEntity = {
      ...base,
      id: 'cv_h',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: (k - 50000) * 2, y: 0 })),
      closed: false,
    };
    const cvV: PolylineEntity = {
      ...base,
      id: 'cv_v',
      type: 'polyline',
      vertices: Array.from({ length: 100000 }, (_, k) => ({ x: 0, y: (k - 50000) * 2 })),
      closed: false,
    };
    cvDoc.entities = [cvH, cvV];
    cvDoc.constraints = [
      { id: 'cv_fv', category: 'geometric', kind: 'fix', entityIds: ['cv_v'] },
      { id: 'cv_c', category: 'geometric', kind: 'coincident', entityIds: ['cv_h', 'cv_v'] },
    ];
    const mkCoincDrag = (dy: number): PolylineEntity => {
      const verts = cvH.vertices.slice();
      verts[50000] = { x: 0, y: dy };
      return { ...cvH, vertices: verts };
    };
    // Warm up frame 0 (builds excluded-vertex cache once)
    solveGripPreviewComponent(cvDoc, cvH, mkCoincDrag(0.1));
    for (let f = 1; f <= 5; f++) {
      const out = solveGripPreviewComponent(cvDoc, cvH, mkCoincDrag(0.1 * f));
      const movedOut = out.find((e): e is PolylineEntity => e.id === 'cv_h')!;
      expect(movedOut.vertices[50000].y).toBeCloseTo(0, 6);
    }
    // Warm on purpose: frames reuse cvDoc after frame 0; a cold frame on a fresh copy must rebuild its caches.
    let cvFrame = 0;
    expectWarmCheaperThanCold(
      '#143 coincident-vertex grip frames, 100,000-vertex polylines, warm vs cold',
      () => solveGripPreviewComponent(cvDoc, cvH, mkCoincDrag(0.1 * (1 + (cvFrame++ % 5)))),
      {
        prepare: () => {
          const d = freshDoc(cvDoc);
          const h = d.entities.find((e): e is PolylineEntity => e.id === 'cv_h')!;
          const verts = h.vertices.slice();
          verts[50000] = { x: 0, y: 0.1 };
          return { d, h, moved: { ...h, vertices: verts } };
        },
        measure: ({ d, h, moved }) => solveGripPreviewComponent(d, h, moved),
      },
    );

    // 144. Round 36 (Claude P2-2 + GPT P2 #5): O(N) `resolveGeometryEditRollback` resolves 1,000 healthy components + 1 broken component in <200ms (down from 1.1-2.8s)!
    // `count` healthy fixed point+line components plus 1 over-constrained line, all moved; the test's own count is 1,000.
    const mkManyRollback = (count: number) => {
      const prevDoc = createBlankDocument();
      const manyEnts: CadEntity[] = [];
      const manyCons: ParametricConstraint[] = [];
      const moved = new Set<string>();
      for (let k = 0; k < count; k++) {
        const lid = `ml_${k}`;
        const pid = `mp_${k}`;
        manyEnts.push(
          { ...base, id: pid, type: 'point', position: pt(k * 20, 0) },
          { ...base, id: lid, type: 'line', p1: pt(k * 20, 0), p2: pt(k * 20 + 10, 0) },
        );
        manyCons.push(
          { id: `mf_${k}`, category: 'geometric', kind: 'fix', entityIds: [pid] },
          { id: `mc_${k}`, category: 'geometric', kind: 'coincident', entityIds: [pid, lid], pointIndices: [0, 0] },
        );
        moved.add(lid);
      }
      manyEnts.push({ ...base, id: 'mb_ln', type: 'line', p1: pt(-50, 0), p2: pt(-40, 0) });
      manyCons.push(
        { id: 'mb_d1', category: 'dimensional', kind: 'distance', entityIds: ['mb_ln'], targetValue: 10 },
        { id: 'mb_d2', category: 'dimensional', kind: 'distance', entityIds: ['mb_ln'], targetValue: 20 },
      );
      moved.add('mb_ln');
      prevDoc.entities = manyEnts;
      prevDoc.constraints = manyCons;
      const nextDoc = {
        ...prevDoc,
        entities: prevDoc.entities.map((e) =>
          e.type === 'line' && moved.has(e.id) ? { ...e, p1: pt(e.p1.x, 5), p2: pt(e.p2.x, 5) } : e,
        ),
      };
      return { prevDoc, nextDoc, moved };
    };
    const manyTiming = expectGrowthUnder(
      'R36 resolveGeometryEditRollback over n healthy components + 1 broken',
      [250, 1000],
      mkManyRollback,
      ({ prevDoc, nextDoc, moved }) => resolveGeometryEditRollback(prevDoc, nextDoc, moved),
      8,
    );
    const manyRes = manyTiming.result;
    expect(manyRes.reject).toBe(false);
    expect(manyRes.merged).toBe(true);
    const sampleHealthy = manyRes.doc.entities.find((e): e is LineEntity => e.id === 'ml_999')!;
    expect(sampleHealthy.p1.y).toBeCloseTo(0, 6);
    expect(sampleHealthy.p2.y).toBeCloseTo(5, 6);
  });

  it('Round 37 regressions: rollback doc-order parity, 1-vertex excluded-coincident cache, ARC boundary parity & PLINE startAmbientTol', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 145. Round 37 (GPT P2-1 + Gemini P2-3): `resolveGeometryEditRollback` preserves exact document constraint order
    // so Gauss-Seidel landing coordinates match healthy-only `solveConstraintsSafe` identically!
    const ordPrev = createBlankDocument();
    const ang30 = Math.PI / 6;
    const rotPt = (p: { x: number; y: number }) =>
      pt(p.x * Math.cos(ang30) - p.y * Math.sin(ang30), p.x * Math.sin(ang30) + p.y * Math.cos(ang30));
    ordPrev.entities = [
      { ...base, id: 'op_pt', type: 'point', position: pt(10, 0) },
      { ...base, id: 'op_ln', type: 'line', p1: pt(0, 0), p2: pt(10, 0) },
      { ...base, id: 'op_brk', type: 'line', p1: pt(100, 0), p2: pt(110, 0) },
    ];
    ordPrev.constraints = [
      { id: 'op_h', category: 'geometric', kind: 'horizontal', entityIds: ['op_ln'] },
      { id: 'op_c', category: 'geometric', kind: 'coincident', entityIds: ['op_pt', 'op_ln'], pointIndices: [0, 1] },
      { id: 'op_d1', category: 'dimensional', kind: 'distance', entityIds: ['op_brk'], targetValue: 10 },
      { id: 'op_d2', category: 'dimensional', kind: 'distance', entityIds: ['op_brk'], targetValue: 20 },
    ];
    const ordNext = {
      ...ordPrev,
      entities: ordPrev.entities.map((e) => {
        if (e.id === 'op_pt' && e.type === 'point') return { ...e, position: rotPt(e.position) };
        if (e.id === 'op_ln' && e.type === 'line') return { ...e, p1: rotPt(e.p1), p2: rotPt(e.p2) };
        if (e.id === 'op_brk' && e.type === 'line') return { ...e, p1: rotPt(e.p1), p2: rotPt(e.p2) };
        return e;
      }),
    };
    const healthyOnlyDoc = {
      ...ordNext,
      entities: ordNext.entities.filter((e) => e.id !== 'op_brk'),
      constraints: (ordNext.constraints ?? []).filter((c) => !c.entityIds.includes('op_brk')),
    };
    const healthyOnlySolved = solveConstraintsSafe(healthyOnlyDoc, {
      priorityEntityIds: new Set(['op_pt', 'op_ln']),
    });
    const mixedResolved = resolveGeometryEditRollback(ordPrev, ordNext, new Set(['op_pt', 'op_ln', 'op_brk']));
    expect(mixedResolved.reject).toBe(false);
    expect(mixedResolved.merged).toBe(true);
    const healthyLine = healthyOnlySolved.doc.entities.find((e): e is LineEntity => e.id === 'op_ln')!;
    const mixedLine = mixedResolved.doc.entities.find((e): e is LineEntity => e.id === 'op_ln')!;
    expect(mixedLine.p1.y).toBeCloseTo(healthyLine.p1.y, 6);
    expect(mixedLine.p2.y).toBeCloseTo(healthyLine.p2.y, 6);

    // 146. Round 37 (GPT P2-2 + Gemini P2-1): 1-vertex polyline with unindexed coincident to fixed 65+ vertex polyline
    // never caches the excluded vertex `[0, 0]` as a stale zero-distance pair (tested in both operand orders!).
    for (const order of ['p1First', 'pBigFirst'] as const) {
      const degDoc = createBlankDocument();
      const p1: PolylineEntity = { ...base, id: 'deg_p1', type: 'polyline', vertices: [pt(0, 0)], closed: false };
      const pBigVerts = Array.from({ length: 80 }, (_, i) => pt(2 * i, 0));
      const pBig: PolylineEntity = { ...base, id: 'deg_big', type: 'polyline', vertices: pBigVerts, closed: false };
      degDoc.entities = [p1, pBig];
      degDoc.constraints = [
        { id: 'deg_fix', category: 'geometric', kind: 'fix', entityIds: ['deg_big'] },
        {
          id: 'deg_coinc',
          category: 'geometric',
          kind: 'coincident',
          entityIds: order === 'p1First' ? ['deg_p1', 'deg_big'] : ['deg_big', 'deg_p1'],
        },
      ];
      const movedP1: PolylineEntity = { ...p1, vertices: [pt(50, 1)] };
      const previewEnts = solveGripPreviewComponent(degDoc, p1, movedP1);
      const previewP1 = previewEnts.find((e): e is PolylineEntity => e.id === 'deg_p1')!;
      const commitDoc = { ...degDoc, entities: [movedP1, pBig] };
      const committed = solveConstraintsSafe(commitDoc, { priorityEntityIds: new Set(['deg_p1']) });
      const commitP1 = committed.doc.entities.find((e): e is PolylineEntity => e.id === 'deg_p1')!;
      expect(previewP1.vertices[0].x).toBeCloseTo(50, 5);
      expect(previewP1.vertices[0].y).toBeCloseTo(0, 5);
      expect(commitP1.vertices[0].x).toBeCloseTo(50, 5);
      expect(commitP1.vertices[0].y).toBeCloseTo(0, 5);
    }

    // 147. Round 37 (GPT P2-3 + Claude P2-2): Center-based ARC preview and commit share one builder/validator at boundaries
    // AND SCA/CSA crossing the negative X axis never jumps by 360°!
    const arcDoc = createBlankDocument();
    // 147a: SCE cursor at center (0,0) -> preview emits NO arc AND commit rejects identically
    let sceState = startCommand('ARC', arcDoc, new Set()).nextState!;
    sceState = handleCommandInput(sceState, 'SCE', arcDoc, pt(0, 0), 0.5).nextState!;
    sceState = handleCommandPoint(sceState, pt(0, 10), arcDoc, 0.5).nextState!;
    sceState = handleCommandPoint(sceState, pt(0, 0), arcDoc, 0.5).nextState!;
    expect(computeCommandPreview(sceState, pt(0, 0), arcDoc).entities.length).toBe(0);
    const sceZeroCommit = handleCommandPoint(sceState, pt(0, 0), arcDoc, 0.5);
    expect(sceZeroCommit.docPatch).toBeUndefined();

    // 147b: SCA & SCL small radius (5e-5) -> preview AND commit both emit identical quarter arc
    for (const mode of ['SCA', 'SCL'] as const) {
      let st = startCommand('ARC', arcDoc, new Set()).nextState!;
      st = handleCommandInput(st, mode, arcDoc, pt(0, 0), 0.5).nextState!;
      st = handleCommandPoint(st, pt(0.00005, 0), arcDoc, 0.5).nextState!;
      st = handleCommandPoint(st, pt(0, 0), arcDoc, 0.5).nextState!;
      const pv = computeCommandPreview(st, pt(0, 0.00005), arcDoc);
      const cm = handleCommandPoint(st, pt(0, 0.00005), arcDoc, 0.5);
      expect(pv.entities.length).toBe(1);
      expect(cm.docPatch).toBeDefined();
      const pvArc = pv.entities[0] as ArcEntity;
      const cmArc = cm.docPatch!(arcDoc).entities[0] as ArcEntity;
      expect(pvArc.radius).toBeCloseTo(cmArc.radius, 9);
      expect(pvArc.startAngle).toBeCloseTo(cmArc.startAngle, 6);
      expect(pvArc.endAngle).toBeCloseTo(cmArc.endAngle, 6);
    }

    // 147c: SCA crossing negative X axis stays smooth (small sweep, not 348° jump)
    let negX = startCommand('ARC', arcDoc, new Set()).nextState!;
    negX = handleCommandInput(negX, 'SCA', arcDoc, pt(0, 0), 0.5).nextState!;
    negX = handleCommandPoint(negX, pt(-10, 1), arcDoc, 0.5).nextState!;
    negX = handleCommandPoint(negX, pt(0, 0), arcDoc, 0.5).nextState!;
    const negXPv = computeCommandPreview(negX, pt(-10, -1), arcDoc).entities[0] as ArcEntity;
    const negXCm = handleCommandPoint(negX, pt(-10, -1), arcDoc, 0.5).docPatch!(arcDoc).entities[0] as ArcEntity;
    const sweepNegX = ((negXPv.endAngle - negXPv.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    expect(sweepNegX).toBeLessThan(0.5); // ~11.4° (~0.20 rad), NOT ~348.6° (~6.08 rad)
    expect(negXCm.startAngle).toBeCloseTo(negXPv.startAngle, 6);
    expect(negXCm.endAngle).toBeCloseTo(negXPv.endAngle, 6);

    // 148. Round 37 (Gemini P2-2): `resolvePlineAxisAnchor` uses `startAmbientTol` at vertex 0 so a typed PLINE start
    // near a fixed point at (0, 0.0005) does NOT suppress `horizontal` on segment 1 in live preview (matching commit!).
    const plDoc = createBlankDocument();
    plDoc.settings.inferConstraints = true;
    plDoc.entities = [
      { ...base, id: 'pl_f0', type: 'point', position: pt(0, 0.0005) },
      { ...base, id: 'pl_f2', type: 'point', position: pt(20, 0) },
    ];
    plDoc.constraints = [
      { id: 'pl_fix0', category: 'geometric', kind: 'fix', entityIds: ['pl_f0'] },
      { id: 'pl_fix2', category: 'geometric', kind: 'fix', entityIds: ['pl_f2'] },
    ];
    const plLive = inferLiveDrawingConstraints({
      doc: plDoc,
      commandName: 'PLINE',
      commandStep: 2,
      commandPoints: [pt(0, 0), pt(10, 0)],
      polyVerts: [pt(0, 0), pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0),
      snap: { kind: 'node', point: pt(20, 0), entityId: 'pl_f2', label: 'Node', guides: [] },
      zoom: 1,
      suppressed: false,
      startSnap: null,
      startWasTyped: true,
    });
    expect(plLive.inferred.some((c) => c.kind === 'horizontal')).toBe(true);
  });

  it('Round 38 regressions: PEDIT Spline/editVertex constraint remapping, RECTANG ghost/commit parity & 2,048-seg Auto-Dim PLINE commit speed', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 149. Round 38 (GPT P1): `PEDIT Spline` on a constrained closed RECTANG must NOT silently rebind vertex 0
    // constraints onto Chaikin replacement vertices and drag an attached POINT away from `(0, 0)`!
    let peDoc = createBlankDocument();
    peDoc.settings.inferConstraints = true;
    peDoc.entities = [{ ...base, id: 'pe_pt', type: 'point', position: pt(0, 0) }];
    let rectSt = startCommand('RECTANG', peDoc, new Set()).nextState!;
    rectSt = handleCommandPoint(rectSt, pt(0, 0), peDoc, 0.5, {
      endSnap: { kind: 'node', point: pt(0, 0), entityId: 'pe_pt', label: 'Node', guides: [], pointIndex: 0 },
    }).nextState!;
    const rectCommit = handleCommandPoint(rectSt, pt(16, 12), peDoc, 0.5);
    peDoc = rectCommit.docPatch!(peDoc);
    const rectEnt = peDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect((peDoc.constraints ?? []).some((c) => c.kind === 'coincident' && c.entityIds.includes('pe_pt'))).toBe(true);

    let peditSt = startCommand('PEDIT', peDoc, new Set([rectEnt.id])).nextState!;
    const splineRes = handleCommandInput(peditSt, 'S', peDoc, pt(0, 0), 0.5);
    expect(splineRes.docPatch).toBeDefined();
    peDoc = splineRes.docPatch!(peDoc);
    const solvedAfterSpline = solveConstraintsSafe(peDoc);
    expect(solvedAfterSpline.rolledBack).toBe(false);
    const ptAfterSpline = solvedAfterSpline.doc.entities.find((e): e is PointEntity => e.id === 'pe_pt')!;
    expect(ptAfterSpline.position.x).toBeCloseTo(0, 6);
    expect(ptAfterSpline.position.y).toBeCloseTo(0, 6);
    expect((solvedAfterSpline.doc.constraints ?? []).filter((c) => c.entityIds.includes(rectEnt.id)).length).toBe(0);

    // 149b: Open 3-vertex PLINE -> `PEDIT Spline` retains & remaps surviving start/end coincidences while dropping deleted corner!
    const openDoc = createBlankDocument();
    const openPl: PolylineEntity = {
      ...base,
      id: 'op_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    openDoc.entities = [
      { ...base, id: 'op_p0', type: 'point', position: pt(0, 0) },
      { ...base, id: 'op_p1', type: 'point', position: pt(10, 0) },
      { ...base, id: 'op_p2', type: 'point', position: pt(10, 10) },
      openPl,
    ];
    openDoc.constraints = [
      { id: 'oc0', category: 'geometric', kind: 'coincident', entityIds: ['op_p0', 'op_pl'], pointIndices: [0, 0] },
      { id: 'oc1', category: 'geometric', kind: 'coincident', entityIds: ['op_p1', 'op_pl'], pointIndices: [0, 1] },
      { id: 'oc2', category: 'geometric', kind: 'coincident', entityIds: ['op_p2', 'op_pl'], pointIndices: [0, 2] },
      { id: 'oh0', category: 'geometric', kind: 'horizontal', entityIds: ['op_pl'], pointIndices: [0, 1] },
    ];
    const openSplined = peditAdvanced(openDoc, openPl, { kind: 'spline', subdivisions: 2 });
    const newLastIdx = openSplined.entity!.vertices.length - 1;
    const remCons = openSplined.doc.constraints ?? [];
    expect(remCons.some((c) => c.id === 'oc0' && c.pointIndices?.[1] === 0)).toBe(true);
    expect(remCons.some((c) => c.id === 'oc2' && c.pointIndices?.[1] === newLastIdx)).toBe(true);
    expect(remCons.some((c) => c.id === 'oc1')).toBe(false);
    expect(remCons.some((c) => c.id === 'oh0')).toBe(false);

    // 149c: `peditAdvanced` editVertex delete remaps surviving vertex indices and drops constraints on deleted vertex
    const delRes = peditAdvanced(openDoc, openPl, { kind: 'editVertex', index: 1, action: 'delete' });
    const delCons = delRes.doc.constraints ?? [];
    expect(delCons.some((c) => c.id === 'oc0' && c.pointIndices?.[1] === 0)).toBe(true);
    expect(delCons.some((c) => c.id === 'oc2' && c.pointIndices?.[1] === 1)).toBe(true);
    expect(delCons.some((c) => c.id === 'oc1')).toBe(false);

    // 150. Round 38 (GPT P2-1): RECTANG ghost (`computeCommandPreview`) matches commit 1:1 for Rotation, Fillet, Chamfer,
    // and hides the ghost when rotated local height/width is zero (matching commit rejection)!
    const rDoc = createBlankDocument();
    // 150a: Rotation = 45
    let rRot = startCommand('RECTANG', rDoc, new Set()).nextState!;
    rRot = handleCommandInput(rRot, 'R', rDoc, pt(0, 0), 0.5).nextState!;
    rRot = handleCommandInput(rRot, '45', rDoc, pt(0, 0), 0.5).nextState!;
    rRot = handleCommandPoint(rRot, pt(0, 0), rDoc, 0.5).nextState!;
    const rotGhost = computeCommandPreview(rRot, pt(10, 20), rDoc).entities[0] as PolylineEntity;
    const rotCommit = handleCommandPoint(rRot, pt(10, 20), rDoc, 0.5).docPatch!(rDoc).entities[0] as PolylineEntity;
    expect(rotGhost.vertices.length).toBe(rotCommit.vertices.length);
    for (let i = 0; i < rotCommit.vertices.length; i++) {
      expect(rotGhost.vertices[i].x).toBeCloseTo(rotCommit.vertices[i].x, 6);
      expect(rotGhost.vertices[i].y).toBeCloseTo(rotCommit.vertices[i].y, 6);
    }
    // Zero local height at (10, 10) for 45° rotation -> ghost emits 0 entities & commit rejects!
    expect(computeCommandPreview(rRot, pt(10, 10), rDoc).entities.length).toBe(0);
    expect(handleCommandPoint(rRot, pt(10, 10), rDoc, 0.5).docPatch).toBeUndefined();

    // 150b: Fillet = 2 & Chamfer = 2 -> ghost matches commit vertices & bulges 1:1
    for (const mode of ['F', 'C'] as const) {
      let rCut = startCommand('RECTANG', rDoc, new Set()).nextState!;
      rCut = handleCommandInput(rCut, mode, rDoc, pt(0, 0), 0.5).nextState!;
      rCut = handleCommandInput(rCut, '2', rDoc, pt(0, 0), 0.5).nextState!;
      rCut = handleCommandPoint(rCut, pt(0, 0), rDoc, 0.5).nextState!;
      const cutGhost = computeCommandPreview(rCut, pt(20, 12), rDoc).entities[0] as PolylineEntity;
      const cutCommit = handleCommandPoint(rCut, pt(20, 12), rDoc, 0.5).docPatch!(rDoc).entities[0] as PolylineEntity;
      expect(cutGhost.vertices.length).toBe(8);
      expect(cutGhost.vertices.length).toBe(cutCommit.vertices.length);
      for (let i = 0; i < cutCommit.vertices.length; i++) {
        expect(cutGhost.vertices[i].x).toBeCloseTo(cutCommit.vertices[i].x, 6);
        expect(cutGhost.vertices[i].y).toBeCloseTo(cutCommit.vertices[i].y, 6);
        expect(cutGhost.vertices[i].bulge ?? 0).toBeCloseTo(cutCommit.vertices[i].bulge ?? 0, 6);
      }
    }

    // 151. Round 38 (GPT P2-2): Finishing a 2,048-segment Auto-Dim PLINE completes commit inference in <500ms (down from 13.7s!)
    const bigPlDoc = createBlankDocument();
    bigPlDoc.settings.inferConstraints = true;
    bigPlDoc.settings.autoDimConstraints = true;
    // The pending PLINE state is built once per size. Finishing returns a new docPatch and never changes the state
    // or bigPlDoc (it has no entities or constraints a cache could hold), so each timed run does the whole commit.
    const mkPlineState = (segs: number) => {
      let st = startCommand('PLINE', bigPlDoc, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), bigPlDoc, 0.5, { typedPoint: true }).nextState!;
      for (let i = 0; i < segs; i++) {
        st = handleCommandInput(st, '@1<0', bigPlDoc, pt(i, 0), 0.5).nextState!;
      }
      return st;
    };
    const segCount = 2048;
    const plStates = new Map([512, segCount].map((n) => [n, mkPlineState(n)] as const));
    const finishTiming = expectGrowthUnder(
      'R38 finishing an n-segment Auto-Dim PLINE',
      [512, segCount],
      (n) => ({ st: plStates.get(n)!, n }),
      ({ st, n }) => {
        const finishRes = handleCommandInput(st, '', bigPlDoc, pt(n, 0), 0.5);
        expect(finishRes.docPatch).toBeDefined();
        return finishRes.docPatch!(bigPlDoc);
      },
      8,
    );
    const finishedDoc = finishTiming.result;
    const distCons = (finishedDoc.constraints ?? []).filter((c) => c.kind === 'distance');
    expect(distCons.length).toBe(segCount);
  });

  it('Round 39 regressions: PEDIT Open closing-edge & insert edge pruning, PEDIT FIX/Join guards, unindexed remap O(1), ARC 3P collinear guard & seg-0 canonicalization', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 152. Round 39 (Claude P1 + GPT P1-1 + Gemini P1-1): `PEDIT Open` drops closing edge `[3, 0]` on an inferred RECTANG
    // AND `editVertex insert` drops split-edge `[0, 1]` while remapping adjacent `[1, 2] -> [2, 3]` and diagonal `[0, 2] -> [0, 3]`!
    let openDoc = createBlankDocument();
    openDoc.settings.inferConstraints = true;
    let rSt = startCommand('RECTANG', openDoc, new Set()).nextState!;
    rSt = handleCommandPoint(rSt, pt(0, 0), openDoc, 0.5).nextState!;
    openDoc = handleCommandPoint(rSt, pt(100, 50), openDoc, 0.5).docPatch!(openDoc);
    const rect = openDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect((openDoc.constraints ?? []).some((c) => c.pointIndices?.[0] === 3 && c.pointIndices?.[1] === 0)).toBe(true);

    const peditOpenSt = startCommand('PEDIT', openDoc, new Set([rect.id])).nextState!;
    const openRes = handleCommandInput(peditOpenSt, 'O', openDoc, pt(0, 0), 0.5);
    expect(openRes.docPatch).toBeDefined();
    openDoc = openRes.docPatch!(openDoc);
    expect((openDoc.constraints ?? []).some((c) => c.pointIndices?.[0] === 3 && c.pointIndices?.[1] === 0)).toBe(false);
    // Moving free vertex 0 to (-20, -7) must NOT pull it back to x=0!
    const movedOpenDoc = {
      ...openDoc,
      entities: openDoc.entities.map((e) =>
        e.id === rect.id && e.type === 'polyline'
          ? { ...e, vertices: e.vertices.map((v, idx) => (idx === 0 ? { ...v, x: -20, y: -7 } : v)) }
          : e,
      ),
    };
    const solvedOpen = solveConstraintsSafe(movedOpenDoc, { priorityEntityIds: new Set([rect.id]) }).doc;
    const solvedOpenPl = solvedOpen.entities.find((e): e is PolylineEntity => e.id === rect.id)!;
    expect(solvedOpenPl.vertices[0].x).toBeCloseTo(-20, 6);

    // editVertex insert after 0 splits edge [0, 1] -> drops horizontal[0, 1], remaps vertical[1, 2] -> [2, 3] and diagonal[0, 2] -> [0, 3]
    const insDoc = createBlankDocument();
    const insPl: PolylineEntity = {
      ...base,
      id: 'ins_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    insDoc.entities = [insPl];
    insDoc.constraints = [
      { id: 'ih0', category: 'geometric', kind: 'horizontal', entityIds: ['ins_pl'], pointIndices: [0, 1] },
      { id: 'iv1', category: 'geometric', kind: 'vertical', entityIds: ['ins_pl'], pointIndices: [1, 2] },
      { id: 'idg', category: 'dimensional', kind: 'distance', entityIds: ['ins_pl'], pointIndices: [0, 2], targetValue: Math.hypot(10, 10) },
    ];
    const insRes = peditAdvanced(insDoc, insPl, { kind: 'editVertex', index: 0, action: 'insert', point: pt(5, 2) });
    const insCons = insRes.doc.constraints ?? [];
    expect(insCons.some((c) => c.id === 'ih0')).toBe(false);
    expect(insCons.some((c) => c.id === 'iv1' && c.pointIndices?.[0] === 2 && c.pointIndices?.[1] === 3)).toBe(true);
    expect(insCons.some((c) => c.id === 'idg' && c.pointIndices?.[0] === 0 && c.pointIndices?.[1] === 3)).toBe(true);

    // 153. Round 39 (GPT P1-2, P1-3 + Gemini P1-2): Vertex-specific FIX blocks PEDIT Spline, AND PEDIT Join skips FIX-constrained neighbors!
    const vFixDoc = createBlankDocument();
    const vFixPl: PolylineEntity = {
      ...base,
      id: 'vf_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    vFixDoc.entities = [vFixPl];
    vFixDoc.constraints = [{ id: 'vf_c', category: 'geometric', kind: 'fix', entityIds: ['vf_pl'], pointIndices: [2] }];
    const vfPedit = startCommand('PEDIT', vFixDoc, new Set(['vf_pl'])).nextState!;
    expect(handleCommandInput(vfPedit, 'S', vFixDoc, pt(0, 0), 0.5).docPatch).toBeUndefined();

    const joinDoc = createBlankDocument();
    const joinPl: PolylineEntity = {
      ...base,
      id: 'jn_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0)],
      closed: false,
    };
    const fixedLn: LineEntity = { ...base, id: 'jn_fix_ln', type: 'line', p1: pt(10, 0), p2: pt(20, 0) };
    joinDoc.entities = [joinPl, fixedLn];
    joinDoc.constraints = [{ id: 'jn_fix', category: 'geometric', kind: 'fix', entityIds: ['jn_fix_ln'] }];
    const jnPedit = startCommand('PEDIT', joinDoc, new Set(['jn_pl'])).nextState!;
    const jnRes = handleCommandInput(jnPedit, 'J', joinDoc, pt(0, 0), 0.5);
    expect(jnRes.docPatch).toBeUndefined();
    const jnOut = jnRes.docPatch ? jnRes.docPatch(joinDoc) : joinDoc;
    expect(jnOut.entities.some((e) => e.id === 'jn_fix_ln')).toBe(true);
    expect((jnOut.constraints ?? []).some((c) => c.id === 'jn_fix')).toBe(true);

    // 154. Round 39 (Claude P2 + GPT P2-1): Unindexed 2-entity `horizontal` stays anchored to vertex 0 across PEDIT Open,
    // AND `PEDIT Open` with two 20,000-vertex polylines joined by unindexed `coincident` completes in <50ms!
    const unidxDoc = createBlankDocument();
    const unidxPl: PolylineEntity = {
      ...base,
      id: 'ui_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 2), pt(0, 5)],
      closed: true,
    };
    unidxDoc.entities = [unidxPl, { ...base, id: 'ui_pt', type: 'point', position: pt(20, 0) }];
    unidxDoc.constraints = [{ id: 'ui_h', category: 'geometric', kind: 'horizontal', entityIds: ['ui_pl', 'ui_pt'] }];
    const uiPedit = startCommand('PEDIT', unidxDoc, new Set(['ui_pl'])).nextState!;
    const uiAfter = handleCommandInput(uiPedit, 'O', unidxDoc, pt(0, 0), 0.5).docPatch!(unidxDoc);
    const uiSolved = solveConstraintsSafe(uiAfter).doc;
    const uiPt = uiSolved.entities.find((e): e is PointEntity => e.id === 'ui_pt')!;
    expect(uiPt.position.y).toBeCloseTo(0, 6);

    const mkBigOpen = (n: number) => {
      const d = createBlankDocument();
      d.entities = [
        { ...base, id: 'bo_a', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => pt(i, 0)), closed: true },
        { ...base, id: 'bo_b', type: 'polyline', vertices: Array.from({ length: n }, (_, i) => pt(0, i)), closed: false },
      ];
      d.constraints = [{ id: 'bo_c', category: 'geometric', kind: 'coincident', entityIds: ['bo_a', 'bo_b'] }];
      return { d, st: startCommand('PEDIT', d, new Set(['bo_a'])).nextState! };
    };
    const peditOpen = ({ d, st }: ReturnType<typeof mkBigOpen>) => handleCommandInput(st, 'O', d, pt(0, 0), 0.5).docPatch!(d);
    const boDoc = runOnce(() => mkBigOpen(20000), peditOpen).result;
    expectGrowthUnder('R39 PEDIT Open on n-vertex polylines with unindexed coincident', [5000, 20000], mkBigOpen, peditOpen);
    expect((boDoc.constraints ?? []).some((c) => c.id === 'bo_c')).toBe(true);

    // 155. Round 39 (GPT P2-2): `ARC 3P` collinear cursor at (20, 0) emits NO `Coincident` badge in live inference!
    const colArcDoc = createBlankDocument();
    colArcDoc.settings.inferConstraints = true;
    colArcDoc.entities = [{ ...base, id: 'ca_pt', type: 'point', position: pt(20, 0) }];
    const colLive = inferLiveDrawingConstraints({
      doc: colArcDoc,
      commandName: 'ARC',
      commandMode: '3P',
      commandStep: 2,
      commandPoints: [pt(0, 0), pt(10, 0)],
      basePoint: pt(10, 0),
      cursorWorld: pt(20, 0),
      snap: { kind: 'node', point: pt(20, 0), entityId: 'ca_pt', label: 'Node', guides: [], pointIndex: 0 },
      zoom: 1,
      suppressed: false,
    });
    expect(colLive.inferred.some((c) => c.kind === 'coincident')).toBe(false);

    // 156. Round 39 (Gemini P2-3): `analyzeParametricDof` treats default seg-0 (`undefined`) and `[0, 1]` as equivalent
    // while keeping seg-1 `[1, 2]` distinct!
    const seg0Doc = createBlankDocument();
    seg0Doc.entities = [
      { ...base, id: 's0_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(20, 0)], closed: false },
    ];
    seg0Doc.constraints = [
      { id: 's0_a', category: 'geometric', kind: 'horizontal', entityIds: ['s0_pl'], pointIndices: [0, 1] },
      { id: 's0_b', category: 'geometric', kind: 'horizontal', entityIds: ['s0_pl'] },
      { id: 's0_c', category: 'geometric', kind: 'horizontal', entityIds: ['s0_pl'], pointIndices: [1, 2] },
    ];
    const seg0Dof = analyzeParametricDof(seg0Doc);
    expect(seg0Dof.redundantConstraintIds).toContain('s0_b');
    expect(seg0Dof.redundantConstraintIds).not.toContain('s0_c');
  });

  it('Round 40 regressions: PEDIT Join chain scoping & 8k speed, reversed DCANGLE PEDIT Open, GCSMOOTH includeCenter=false, GCTANGENT polyline edge & symmetric guard', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 157. Round 40 (Claude P1 + GPT P1-3): `PEDIT Join` joins ONLY the chain connected to `pl`,
    // leaving unrelated touching lines & their constraints untouched, and runs in <80ms on 8,000 disconnected lines!
    const isoDoc = createBlankDocument();
    const isoPl: PolylineEntity = { ...base, id: 'iso_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0)], closed: false };
    const farA: LineEntity = { ...base, id: 'far_a', type: 'line', p1: pt(100, 100), p2: pt(110, 100) };
    const farB: LineEntity = { ...base, id: 'far_b', type: 'line', p1: pt(110, 100), p2: pt(110, 110) };
    isoDoc.entities = [isoPl, farA, farB];
    isoDoc.constraints = [
      { id: 'fc_h', category: 'geometric', kind: 'horizontal', entityIds: ['far_a'] },
      { id: 'fc_p', category: 'geometric', kind: 'perpendicular', entityIds: ['far_a', 'far_b'] },
      { id: 'fc_c', category: 'geometric', kind: 'coincident', entityIds: ['far_a', 'far_b'], pointIndices: [1, 0] },
    ];
    const isoPedit = startCommand('PEDIT', isoDoc, new Set(['iso_pl'])).nextState!;
    const isoJoin = handleCommandInput(isoPedit, 'J', isoDoc, pt(0, 0), 0.5);
    expect(isoJoin.docPatch).toBeUndefined();
    const directJoin = peditAdvanced(isoDoc, isoPl, { kind: 'join', candidateIds: ['far_a', 'far_b'] });
    expect(directJoin.entity).toBe(isoPl);
    expect(directJoin.doc.entities.some((e) => e.id === 'far_a')).toBe(true);
    expect(directJoin.doc.entities.some((e) => e.id === 'far_b')).toBe(true);
    expect((directJoin.doc.constraints ?? []).length).toBe(3);

    // 8,000 disconnected lines perf check (<100ms, down from 365ms)
    const mkManyJoin = (n: number) => {
      const d = createBlankDocument();
      const pl: PolylineEntity = { ...base, id: 'mj_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0)], closed: false };
      const ents: CadEntity[] = [pl];
      const candidateIds: string[] = [];
      for (let k = 0; k < n; k++) {
        const lid = `mjl_${k}`;
        ents.push({ ...base, id: lid, type: 'line', p1: pt(50 + k * 5, 0), p2: pt(52 + k * 5, 0) });
        candidateIds.push(lid);
      }
      d.entities = ents;
      return { d, pl, candidateIds };
    };
    const joinMany = ({ d, pl, candidateIds }: ReturnType<typeof mkManyJoin>) => ({
      pl,
      res: peditAdvanced(d, pl, { kind: 'join', candidateIds }),
    });
    const mjResult = runOnce(() => mkManyJoin(8000), joinMany).result;
    expect(mjResult.res.entity).toBe(mjResult.pl);
    expectGrowthUnder('R40 PEDIT Join with n disconnected lines', [2000, 8000], mkManyJoin, joinMany);

    // 158. Round 40 (GPT P1-1 + Gemini P1-1): `PEDIT Reverse` -> `PEDIT Open` preserves reversed surviving `angle [2, 1]`
    // and drops reversed deleted closing-edge `angle [0, 3]` (never rebinding onto `[0, 1]` or `[2, 3]`!).
    let angDoc = createBlankDocument();
    const angRect: PolylineEntity = {
      ...base,
      id: 'ar_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)],
      closed: true,
    };
    angDoc.entities = [angRect];
    angDoc.constraints = [
      { id: 'ar_right', category: 'dimensional', kind: 'angle', entityIds: ['ar_pl'], pointIndices: [1, 2], targetValue: 90 },
      { id: 'ar_close', category: 'dimensional', kind: 'angle', entityIds: ['ar_pl'], pointIndices: [3, 0], targetValue: 270 },
    ];
    let revSt = startCommand('PEDIT', angDoc, new Set(['ar_pl'])).nextState!;
    angDoc = handleCommandInput(revSt, 'R', angDoc, pt(0, 0), 0.5).docPatch!(angDoc);
    let openSt = startCommand('PEDIT', angDoc, new Set(['ar_pl'])).nextState!;
    angDoc = handleCommandInput(openSt, 'O', angDoc, pt(0, 0), 0.5).docPatch!(angDoc);
    const angConsAfter = angDoc.constraints ?? [];
    expect(angConsAfter.some((c) => c.id === 'ar_close')).toBe(false);
    const rightAfter = angConsAfter.find((c) => c.id === 'ar_right')!;
    expect(rightAfter.pointIndices).toEqual([2, 1]);
    const angSolved = solveConstraintsSafe(angDoc);
    expect(angSolved.rolledBack).toBe(false);
    const solvedRect = angSolved.doc.entities.find((e): e is PolylineEntity => e.id === 'ar_pl')!;
    expect(solvedRect.vertices[3].x).toBeCloseTo(0, 5);
    expect(solvedRect.vertices[3].y).toBeCloseTo(0, 5);

    // 159. Round 40 (GPT P1-2 + Gemini P3): `PEDIT Spline` with unindexed `GCSMOOTH` on polyline + arc
    // resolves with `includeCenter = false` (endpoint 0, NEVER arc center 2!), staying solvable!
    let smDoc = createBlankDocument();
    const smPl: PolylineEntity = {
      ...base,
      id: 'sm_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(4, 0), pt(4, 4), pt(0, 1)],
      closed: false,
    };
    const smArc: ArcEntity = {
      ...base,
      id: 'sm_arc',
      type: 'arc',
      center: pt(0, 1),
      radius: 1,
      startAngle: Math.PI,
      endAngle: 1.5 * Math.PI,
      clockwise: false,
    };
    smDoc.entities = [smPl, smArc];
    smDoc.constraints = [{ id: 'sm_c', category: 'geometric', kind: 'smooth', entityIds: ['sm_pl', 'sm_arc'] }];
    const smPedit = startCommand('PEDIT', smDoc, new Set(['sm_pl'])).nextState!;
    const smOut = handleCommandInput(smPedit, 'S', smDoc, pt(0, 0), 0.5);
    expect(smOut.docPatch).toBeDefined();
    smDoc = smOut.docPatch!(smDoc);
    const smCon = (smDoc.constraints ?? []).find((c) => c.id === 'sm_c')!;
    expect(smCon.pointIndices?.[0]).toBe(0);
    expect(smCon.pointIndices?.[1]).not.toBe(2); // NEVER arc center!
    const smSolved = solveConstraintsSafe(smDoc);
    expect(smSolved.rolledBack).toBe(false);
    expect(smSolved.maxError).toBeLessThan(1e-5);

    // 160. Round 40 (GPT P1-4): `GCTANGENT` records the clicked polyline edge index (edge 1),
    // leaving an already-tangent circle at `(12, 5)` in place instead of moving it to edge 0!
    let tanDoc = createBlankDocument();
    const tanPl: PolylineEntity = {
      ...base,
      id: 'tn_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    const tanCir: CircleEntity = { ...base, id: 'tn_c', type: 'circle', center: pt(12, 5), radius: 2 };
    tanDoc.entities = [tanPl, tanCir];
    let tanSt = startCommand('GCTANGENT', tanDoc, new Set()).nextState!;
    tanSt = handleCommandPoint(tanSt, pt(10, 8), tanDoc, 1).nextState!;
    const tanRes = handleCommandPoint(tanSt, pt(14, 5), tanDoc, 1);
    expect(tanRes.docPatch).toBeDefined();
    tanDoc = tanRes.docPatch!(tanDoc);
    const tanCon = (tanDoc.constraints ?? []).find((c) => c.kind === 'tangent')!;
    expect(tanCon.pointIndices).toEqual([1, 0]);
    const tanCirAfter = tanDoc.entities.find((e): e is CircleEntity => e.id === 'tn_c')!;
    expect(tanCirAfter.center.x).toBeCloseTo(12, 5);
    expect(tanCirAfter.center.y).toBeCloseTo(5, 5);

    // 161. Round 40 (Gemini P2-2): `symmetric` polyline constraints are dropped when a mirrored polyline
    // changes vertex count (`editVertex insert`) or open/closed state (`PEDIT Open`), or axis edge 0 is split!
    const symDoc = createBlankDocument();
    const symA: PolylineEntity = {
      ...base,
      id: 'sy_a',
      type: 'polyline',
      vertices: [pt(-10, 0), pt(-2, 0), pt(-2, 5), pt(-10, 5)],
      closed: true,
    };
    const symB: PolylineEntity = {
      ...base,
      id: 'sy_b',
      type: 'polyline',
      vertices: [pt(10, 0), pt(2, 0), pt(2, 5), pt(10, 5)],
      closed: true,
    };
    const symAxis: LineEntity = { ...base, id: 'sy_ax', type: 'line', p1: pt(0, -10), p2: pt(0, 20) };
    symDoc.entities = [symA, symB, symAxis];
    symDoc.constraints = [{ id: 'sy_c', category: 'geometric', kind: 'symmetric', entityIds: ['sy_a', 'sy_b', 'sy_ax'] }];
    const symOpenSt = startCommand('PEDIT', symDoc, new Set(['sy_a'])).nextState!;
    const symOpenDoc = handleCommandInput(symOpenSt, 'O', symDoc, pt(0, 0), 0.5).docPatch!(symDoc);
    expect((symOpenDoc.constraints ?? []).some((c) => c.id === 'sy_c')).toBe(false);
    const symInsDoc = peditAdvanced(symDoc, symA, { kind: 'editVertex', index: 1, action: 'insert', point: pt(-2, 2.5) }).doc;
    expect((symInsDoc.constraints ?? []).some((c) => c.id === 'sy_c')).toBe(false);
  });

  it('Round 41 regressions: TRIM & FILLET-P polyline remap + central guard, atomic/O(N) PEDIT Join, bulged GCTANGENT/GCSMOOTH, PEDIT Close & REVERSE symmetric', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 162. Round 41 (Claude P1-A): `TRIM` on a constrained 100x50 rectangle remaps surviving edges and preserves the trim gap!
    let trDoc = createBlankDocument();
    const trRect: PolylineEntity = {
      ...base,
      id: 'tr_rect',
      type: 'polyline',
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)],
      closed: true,
    };
    const cut1: LineEntity = { ...base, id: 'tr_c1', type: 'line', p1: pt(30, -10), p2: pt(30, 60) };
    const cut2: LineEntity = { ...base, id: 'tr_c2', type: 'line', p1: pt(70, -10), p2: pt(70, 60) };
    trDoc.entities = [trRect, cut1, cut2];
    trDoc.constraints = [
      { id: 'tr_h0', category: 'geometric', kind: 'horizontal', entityIds: ['tr_rect'], pointIndices: [0, 1] },
      { id: 'tr_v1', category: 'geometric', kind: 'vertical', entityIds: ['tr_rect'], pointIndices: [1, 2] },
      { id: 'tr_h2', category: 'geometric', kind: 'horizontal', entityIds: ['tr_rect'], pointIndices: [2, 3] },
      { id: 'tr_v3', category: 'geometric', kind: 'vertical', entityIds: ['tr_rect'], pointIndices: [3, 0] },
    ];
    const trimSt = startCommand('TRIM', trDoc, new Set()).nextState!;
    const trimRes = handleCommandPoint(trimSt, pt(50, 50), trDoc, 2);
    expect(trimRes.docPatch).toBeDefined();
    trDoc = trimRes.docPatch!(trDoc);
    const trimmedSolved = solveConstraintsSafe(trDoc);
    expect(trimmedSolved.rolledBack).toBe(false);
    const trimmedPl = trimmedSolved.doc.entities.find((e): e is PolylineEntity => e.id === 'tr_rect')!;
    expect(trimmedPl.closed).toBe(false);
    // Gap between x=30 and x=70 at y=50 MUST stay open (vertex 0 at x=30, last vertex at x=70 — NOT collapsed to x=100!)
    expect(trimmedPl.vertices[0].x).toBeCloseTo(30, 4);
    expect(trimmedPl.vertices[trimmedPl.vertices.length - 1].x).toBeCloseTo(70, 4);
    // Cut top edge dropped while surviving 3 edges remain constrained!
    expect((trimmedSolved.doc.constraints ?? []).length).toBe(3);

    // 163. Round 41 (Claude P1-B): `FILLET Polyline` (R=10) on constrained 100x50 rectangle produces clean 8-vertex filleted
    // geometry without self-intersection, AND central `pruneStalePolylineTopologyConstraints` catches unmapped edits!
    let fpDoc = createBlankDocument();
    fpDoc.entities = [{ ...trRect, id: 'fp_rect' }];
    fpDoc.constraints = [
      { id: 'fp_h0', category: 'geometric', kind: 'horizontal', entityIds: ['fp_rect'], pointIndices: [0, 1] },
      { id: 'fp_v1', category: 'geometric', kind: 'vertical', entityIds: ['fp_rect'], pointIndices: [1, 2] },
      { id: 'fp_h2', category: 'geometric', kind: 'horizontal', entityIds: ['fp_rect'], pointIndices: [2, 3] },
      { id: 'fp_v3', category: 'geometric', kind: 'vertical', entityIds: ['fp_rect'], pointIndices: [3, 0] },
    ];
    let fpSt = startCommand('FILLET', fpDoc, new Set()).nextState!;
    fpSt = handleCommandInput(fpSt, 'R', fpDoc, pt(0, 0), 1).nextState!;
    fpSt = handleCommandInput(fpSt, '10', fpDoc, pt(0, 0), 1).nextState!;
    fpSt = handleCommandInput(fpSt, 'P', fpDoc, pt(0, 0), 1).nextState!;
    const fpRes = handleCommandPoint(fpSt, pt(50, 0), fpDoc, 2);
    expect(fpRes.docPatch).toBeDefined();
    fpDoc = fpRes.docPatch!(fpDoc);
    const fpSolved = solveConstraintsSafe(fpDoc);
    expect(fpSolved.rolledBack).toBe(false);
    const fpPl = fpSolved.doc.entities.find((e): e is PolylineEntity => e.id === 'fp_rect')!;
    expect(fpPl.vertices.length).toBe(8);
    expect(fpPl.vertices.every((v) => v.x >= -1e-4 && v.x <= 100 + 1e-4 && v.y >= -1e-4 && v.y <= 50 + 1e-4)).toBe(true);

    // Central safety net catches direct/LISP vertex-count mutation on constrained polyline
    const rawMutDoc = {
      ...trDoc,
      entities: trDoc.entities.map((e) =>
        e.id === 'tr_rect' && e.type === 'polyline'
          ? { ...e, vertices: [pt(0, 0), pt(50, 0), pt(50, 25)], closed: true }
          : e,
      ),
    };
    const prunedDoc = pruneStalePolylineTopologyConstraints(trDoc, rawMutDoc);
    // Only the collinear horizontal base (0,0)->(50,0) survives remapped to [0,1]; the 2 broken vertical edges are pruned!
    expect((prunedDoc.constraints ?? []).map((c) => c.id)).toEqual(['tr_h0']);
    expect((prunedDoc.constraints ?? [])[0].pointIndices).toEqual([0, 1]);
    // Completely unmapped vertices drop all constraints!
    const rawUnmappedDoc = {
      ...trDoc,
      entities: trDoc.entities.map((e) =>
        e.id === 'tr_rect' && e.type === 'polyline'
          ? { ...e, vertices: [pt(5, 5), pt(50, 15), pt(25, 40)], closed: true }
          : e,
      ),
    };
    expect((pruneStalePolylineTopologyConstraints(trDoc, rawUnmappedDoc).constraints ?? []).length).toBe(0);

    // 164. Round 41 (GPT P1-1 + P2 perf): `PEDIT Join` consumes open polylines atomically (preserving ALL segments of B)
    // AND joins a 16,000-line connected chain in O(N) (<150ms)!
    const atomDoc = createBlankDocument();
    const plA: PolylineEntity = { ...base, id: 'at_a', type: 'polyline', vertices: [pt(0, 0), pt(10, 0)], closed: false };
    const lnE: LineEntity = { ...base, id: 'at_e', type: 'line', p1: pt(0, 0), p2: pt(0, 5) };
    const lnC: LineEntity = { ...base, id: 'at_c', type: 'line', p1: pt(0, 0), p2: pt(20, 5) };
    const plB: PolylineEntity = { ...base, id: 'at_b', type: 'polyline', vertices: [pt(10, 0), pt(20, 5), pt(30, 5)], closed: false };
    atomDoc.entities = [plA, lnE, lnC, plB];
    atomDoc.constraints = [{ id: 'at_hb', category: 'geometric', kind: 'horizontal', entityIds: ['at_b'], pointIndices: [1, 2] }];
    const atPedit = startCommand('PEDIT', atomDoc, new Set(['at_a'])).nextState!;
    const atOut = handleCommandInput(atPedit, 'J', atomDoc, pt(0, 0), 0.5).docPatch!(atomDoc);
    const joinedPl = atOut.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    // Polyline B's (20,5) -> (30,5) endpoint MUST survive in the joined polyline (never torn off & deleted!)
    expect(joinedPl.vertices.some((v) => Math.abs(v.x - 30) < 1e-4 && Math.abs(v.y - 5) < 1e-4)).toBe(true);

    // Connected 16,000-line chain O(N) perf test (<200ms, down from 177-610ms)
    // A seed polyline plus `count - 1` connected lines; the test's own count is 16,000.
    const mkConnChain = (count: number) => {
      const connDoc = createBlankDocument();
      const connPl: PolylineEntity = { ...base, id: 'cn_0', type: 'polyline', vertices: [pt(0, 0), pt(1, 0)], closed: false };
      const connEnts: CadEntity[] = [connPl];
      const connCands: string[] = [];
      for (let k = 1; k < count; k++) {
        const lid = `cn_${k}`;
        connEnts.push({ ...base, id: lid, type: 'line', p1: pt(k, 0), p2: pt(k + 1, 0) });
        connCands.push(lid);
      }
      connDoc.entities = connEnts;
      return { connDoc, connPl, connCands };
    };
    const connTiming = expectGrowthUnder(
      'R41 PEDIT Join of an n-line connected chain',
      [4000, 16000],
      mkConnChain,
      ({ connDoc, connPl, connCands }) => peditAdvanced(connDoc, connPl, { kind: 'join', candidateIds: connCands }),
      12,
    );
    const connRes = connTiming.result;
    expect(connRes.entity!.vertices.length).toBe(16001);

    // 165. Round 41 (GPT P1-2): Bulged semicircular polyline (-5,0)->(5,0) (bulge=1) honors exact arc tangency & smooth tangent!
    let bulgDoc = createBlankDocument();
    const bulgPl: PolylineEntity = {
      ...base,
      id: 'bg_pl',
      type: 'polyline',
      vertices: [{ x: -5, y: 0, bulge: 1 }, { x: 5, y: 0 }],
      closed: false,
    };
    const bulgCir: CircleEntity = { ...base, id: 'bg_c', type: 'circle', center: pt(0, -7), radius: 2 };
    const bulgLn: LineEntity = { ...base, id: 'bg_l', type: 'line', p1: pt(-5, 0), p2: pt(-5, 5) };
    bulgDoc.entities = [bulgPl, bulgCir, bulgLn];
    let bgTanSt = startCommand('GCTANGENT', bulgDoc, new Set()).nextState!;
    bgTanSt = handleCommandPoint(bgTanSt, pt(-3, -4), bulgDoc, 1).nextState!;
    bulgDoc = handleCommandPoint(bgTanSt, pt(0, -9), bulgDoc, 1).docPatch!(bulgDoc);
    const bgCirAfter = bulgDoc.entities.find((e): e is CircleEntity => e.id === 'bg_c')!;
    expect(bgCirAfter.center.x).toBeCloseTo(0, 5);
    expect(bgCirAfter.center.y).toBeCloseTo(-7, 5);

    let bgSmSt = startCommand('GCSMOOTH', bulgDoc, new Set()).nextState!;
    bgSmSt = handleCommandPoint(bgSmSt, pt(-4.9, -1), bulgDoc, 1).nextState!;
    bulgDoc = handleCommandPoint(bgSmSt, pt(-5, 1), bulgDoc, 1).docPatch!(bulgDoc);
    const bgLnAfter = bulgDoc.entities.find((e): e is LineEntity => e.id === 'bg_l')!;
    expect(bgLnAfter.p1.x).toBeCloseTo(-5, 5);
    expect(bgLnAfter.p2.x).toBeCloseTo(-5, 5); // Stays vertical (NOT rotated onto horizontal chord!)

    // 166. Round 41 (GPT P1-3 + Gemini P2-1): `PEDIT Close` drops stale `symmetric` constraint on open mirrored polylines,
    // AND `solver.ts` `symmetry()` returns `Infinity` if open/closed flags mismatch!
    const symClDoc = createBlankDocument();
    const sOpenA: PolylineEntity = { ...base, id: 'sc_a', type: 'polyline', vertices: [pt(-10, 0), pt(-2, 0), pt(-2, 5)], closed: false };
    const sOpenB: PolylineEntity = { ...base, id: 'sc_b', type: 'polyline', vertices: [pt(10, 0), pt(2, 0), pt(2, 5)], closed: false };
    const sAx: LineEntity = { ...base, id: 'sc_ax', type: 'line', p1: pt(0, -5), p2: pt(0, 10) };
    symClDoc.entities = [sOpenA, sOpenB, sAx];
    symClDoc.constraints = [{ id: 'sc_sym', category: 'geometric', kind: 'symmetric', entityIds: ['sc_a', 'sc_b', 'sc_ax'] }];
    const scPedit = startCommand('PEDIT', symClDoc, new Set(['sc_a'])).nextState!;
    const scAfter = handleCommandInput(scPedit, 'C', symClDoc, pt(0, 0), 0.5).docPatch!(symClDoc);
    expect((scAfter.constraints ?? []).some((c) => c.id === 'sc_sym')).toBe(false);
    // Direct solver check: mismatched open/closed pair MUST NOT converge or silently close `sOpenB`!
    const mismatchDoc = {
      ...symClDoc,
      entities: [{ ...sOpenA, closed: true }, sOpenB, sAx],
    };
    const mismatchRes = solveConstraints(mismatchDoc, 10, 1e-6);
    expect(mismatchRes.converged).toBe(false);
    expect(mismatchRes.doc.entities.find((e): e is PolylineEntity => e.id === 'sc_b')!.closed).toBe(false);

    // 167. Round 41 (Gemini P2-2): `PEDIT Reverse` on a 3-vertex L-shaped polyline used as `symmetric` axis drops stale `symmetric`!
    const axRevDoc = createBlankDocument();
    const lA: LineEntity = { ...base, id: 'ar_la', type: 'line', p1: pt(-5, 0), p2: pt(-5, 10) };
    const lB: LineEntity = { ...base, id: 'ar_lb', type: 'line', p1: pt(5, 0), p2: pt(5, 10) };
    const axL: PolylineEntity = { ...base, id: 'ar_ax', type: 'polyline', vertices: [pt(0, 0), pt(0, 10), pt(10, 10)], closed: false };
    axRevDoc.entities = [lA, lB, axL];
    axRevDoc.constraints = [{ id: 'ar_sym', category: 'geometric', kind: 'symmetric', entityIds: ['ar_la', 'ar_lb', 'ar_ax'] }];
    const arPedit = startCommand('PEDIT', axRevDoc, new Set(['ar_ax'])).nextState!;
    const arAfter = handleCommandInput(arPedit, 'R', axRevDoc, pt(0, 0), 0.5).docPatch!(axRevDoc);
    expect((arAfter.constraints ?? []).some((c) => c.id === 'ar_sym')).toBe(false);
  });

  it('Round 42 regressions: same-count TRIM, REVERSE mirrored symmetric member, bulged GCTANGENT rotation, structuredClone/GEOMETRYDOCTOR safety net, entmod reorder & O(V) dense match', () => {
    const base = {
      layer: '0',
      color: 'BYLAYER' as const,
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    // 168. Round 42 (Claude P1-1 + GPT P1-1): Same-vertex-count TRIM on open polyline drops constraints on cut endpoint/edge
    // so the commit solve NEVER restores the trimmed-off piece!
    let scDoc = createBlankDocument();
    const scPl: PolylineEntity = {
      ...base,
      id: 'sc_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(200, 50)],
      closed: false,
    };
    const scCut: LineEntity = { ...base, id: 'sc_cut', type: 'line', p1: pt(150, 0), p2: pt(150, 100) };
    const scEnd: LineEntity = { ...base, id: 'sc_end', type: 'line', p1: pt(200, 50), p2: pt(200, 80) };
    scDoc.entities = [scPl, scCut, scEnd];
    scDoc.constraints = [
      { id: 'sc_d', category: 'dimensional', kind: 'distance', entityIds: ['sc_pl'], pointIndices: [2, 3], targetValue: 100 },
      { id: 'sc_c', category: 'geometric', kind: 'coincident', entityIds: ['sc_pl', 'sc_end'], pointIndices: [3, 0] },
    ];
    const scTrimSt = startCommand('TRIM', scDoc, new Set()).nextState!;
    const scTrimRes = handleCommandPoint(scTrimSt, pt(180, 50), scDoc, 2);
    expect(scTrimRes.docPatch).toBeDefined();
    scDoc = scTrimRes.docPatch!(scDoc);
    const scSolved = solveConstraintsSafe(scDoc, { scopeEntityIds: new Set(['sc_pl']) });
    const scPlAfter = scSolved.doc.entities.find((e): e is PolylineEntity => e.id === 'sc_pl')!;
    expect(scPlAfter.vertices.length).toBe(4);
    expect(scPlAfter.vertices[3].x).toBeCloseTo(150, 4); // Trim preserved (NOT undone back to 200!)
    expect((scDoc.constraints ?? []).length).toBe(0);

    // 169. Round 42 (Claude P1-2): `PEDIT Reverse` on ONE mirrored member of `symmetric` drops `symmetric` cleanly
    // so its partner and any attached lines are NEVER silently reversed/dragged!
    let smRevDoc = createBlankDocument();
    const smA: PolylineEntity = { ...base, id: 'smr_a', type: 'polyline', vertices: [pt(-10, 0), pt(-2, 0), pt(-2, 5)], closed: false };
    const smB: PolylineEntity = { ...base, id: 'smr_b', type: 'polyline', vertices: [pt(10, 0), pt(2, 0), pt(2, 5)], closed: false };
    const smAx: LineEntity = { ...base, id: 'smr_ax', type: 'line', p1: pt(0, -5), p2: pt(0, 10) };
    const smK: LineEntity = { ...base, id: 'smr_k', type: 'line', p1: pt(10, 0), p2: pt(15, 0) };
    smRevDoc.entities = [smA, smB, smAx, smK];
    smRevDoc.constraints = [
      { id: 'smr_sym', category: 'geometric', kind: 'symmetric', entityIds: ['smr_a', 'smr_b', 'smr_ax'] },
      { id: 'smr_c', category: 'geometric', kind: 'coincident', entityIds: ['smr_b', 'smr_k'], pointIndices: [0, 0] },
    ];
    const smRevSt = startCommand('PEDIT', smRevDoc, new Set(['smr_a'])).nextState!;
    smRevDoc = handleCommandInput(smRevSt, 'R', smRevDoc, pt(0, 0), 0.5).docPatch!(smRevDoc);
    expect((smRevDoc.constraints ?? []).some((c) => c.id === 'smr_sym')).toBe(false);
    const smRevSolved = solveConstraintsSafe(smRevDoc).doc;
    const smKAfter = smRevSolved.entities.find((e): e is LineEntity => e.id === 'smr_k')!;
    expect(smKAfter.p1.x).toBeCloseTo(10, 5);
    expect(smKAfter.p1.y).toBeCloseTo(0, 5);

    // 170. Round 42 (Claude P2-1 + GPT P1-2 + Gemini P1-2): `GCTANGENT` with FIXED circle `(0, 7, r=2)` picked FIRST
    // and lower semicircle `(-5,0)->(5,0)` (`bulge=1`) rotates the bulged polyline cleanly to tangency (0 error, no rollback!).
    let bgRotDoc = createBlankDocument();
    const fixCir: CircleEntity = { ...base, id: 'bgr_c', type: 'circle', center: pt(0, 7), radius: 2 };
    const bgSemi: PolylineEntity = {
      ...base,
      id: 'bgr_pl',
      type: 'polyline',
      vertices: [{ x: -5, y: 0, bulge: 1 }, { x: 5, y: 0 }],
      closed: false,
    };
    bgRotDoc.entities = [fixCir, bgSemi];
    bgRotDoc.constraints = [{ id: 'bgr_fix', category: 'geometric', kind: 'fix', entityIds: ['bgr_c'] }];
    let bgRotSt = startCommand('GCTANGENT', bgRotDoc, new Set()).nextState!;
    bgRotSt = handleCommandPoint(bgRotSt, pt(0, 9), bgRotDoc, 1).nextState!;
    const bgRotRes = handleCommandPoint(bgRotSt, pt(-3, -4), bgRotDoc, 1);
    expect(bgRotRes.docPatch).toBeDefined();
    bgRotDoc = bgRotRes.docPatch!(bgRotDoc);
    const bgRotSolved = solveConstraintsSafe(bgRotDoc);
    expect(bgRotSolved.rolledBack).toBe(false);
    expect(bgRotSolved.maxError).toBeLessThan(1e-4);

    // 171. Round 42 (Claude P1/P2-3 + Gemini P1-1): `pruneStalePolylineTopologyConstraints` catches BOTH
    // `structuredClone` (`GEOMETRYDOCTOR` simplifying a 6-vertex constrained polyline) AND commits that also delete another constrained line!
    const docDoc = createBlankDocument();
    const docPl: PolylineEntity = {
      ...base,
      id: 'gd_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(20, 0.0005), pt(40, 0), pt(60, 0.0005), pt(80, 0), pt(100, 0)],
      closed: false,
    };
    const docLn: LineEntity = { ...base, id: 'gd_ln', type: 'line', p1: pt(100, 0), p2: pt(100, 20) };
    const docExtra: LineEntity = { ...base, id: 'gd_extra', type: 'line', p1: pt(200, 0), p2: pt(210, 0) };
    docDoc.entities = [docPl, docLn, docExtra];
    docDoc.constraints = [
      { id: 'gd_c', category: 'geometric', kind: 'coincident', entityIds: ['gd_pl', 'gd_ln'], pointIndices: [5, 0] },
      { id: 'gd_h', category: 'geometric', kind: 'horizontal', entityIds: ['gd_extra'] },
    ];
    const gdOut = runGeometryDoctor(docDoc, {
      simplifyTolerance: 0.01,
      autoFix: true,
    });
    const gdPlAfter = gdOut.doc.entities.find((e): e is PolylineEntity => e.id === 'gd_pl')!;
    expect(gdPlAfter.vertices.length).toBeLessThan(6);
    const afterPrune = pruneOrphanedConstraints(
      pruneStalePolylineTopologyConstraints(docDoc, {
        ...gdOut.doc,
        entities: gdOut.doc.entities.filter((e) => e.id !== 'gd_extra'),
      }),
    );
    const gdConAfter = (afterPrune.constraints ?? []).find((c) => c.id === 'gd_c')!;
    expect(gdConAfter.pointIndices?.[0]).toBe(gdPlAfter.vertices.length - 1);
    expect((afterPrune.constraints ?? []).some((c) => c.id === 'gd_h')).toBe(false);

    // 172. Round 42 (GPT P1-3): AutoLISP `entmod` reversing a constrained L-polyline remaps vertex index 0 -> 2
    // so `(0,0)` stays anchored at the reversed end instead of collapsing the polyline!
    const lispDoc = createBlankDocument();
    const lispPt: PointEntity = { ...base, id: 'lp_pt', type: 'point', position: pt(0, 0) };
    const lispPl: PolylineEntity = {
      ...base,
      id: 'lp_pl',
      type: 'polyline',
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10)],
      closed: false,
    };
    lispDoc.entities = [lispPt, lispPl];
    lispDoc.constraints = [
      { id: 'lp_fix', category: 'geometric', kind: 'fix', entityIds: ['lp_pt'] },
      { id: 'lp_c', category: 'geometric', kind: 'coincident', entityIds: ['lp_pt', 'lp_pl'], pointIndices: [0, 0] },
    ];
    const lispRun = runAutoLisp(
      `(setq e (entlast))
       (setq ed (entget e))
       (setq verts '())
       (setq rest '())
       (foreach pair ed (if (= (car pair) 10) (setq verts (cons pair verts)) (setq rest (append rest (list pair)))))
       (entmod (append rest verts))`,
      lispDoc,
    );
    expect(lispRun.error).toBeUndefined();
    const lispPlAfter = lispRun.doc.entities.find((e): e is PolylineEntity => e.id === 'lp_pl')!;
    expect(lispPlAfter.vertices[0].x).toBeCloseTo(10, 4);
    expect(lispPlAfter.vertices[0].y).toBeCloseTo(10, 4);
    expect(lispPlAfter.vertices[2].x).toBeCloseTo(0, 4);
    expect(lispPlAfter.vertices[2].y).toBeCloseTo(0, 4);

    // 173. Round 42 (Claude P2-2 + GPT P2-4): `remapPolylineConstraintsByGeometryMatch` on 16,000 unique vertices
    // packed inside a 1e-3 x 1e-3 cell runs in <200ms (down from 2,640ms), AND `joinEntities` on a 4,000-line hub runs in <100ms!
    // `count` unique vertices packed 128 per row at 5e-6 spacing; the test's own count is 16,000.
    const mkDenseMatch = (count: number) => {
      const denseDoc = createBlankDocument();
      const denseVerts = Array.from({ length: count }, (_, i) => pt((i % 128) * 5e-6, Math.floor(i / 128) * 5e-6));
      const denseBefore: PolylineEntity = { ...base, id: 'dn_pl', type: 'polyline', vertices: denseVerts, closed: false };
      const denseAfter: PolylineEntity = { ...denseBefore, vertices: denseVerts.slice(1) };
      denseDoc.entities = [denseAfter];
      denseDoc.constraints = [{ id: 'dn_h', category: 'geometric', kind: 'horizontal', entityIds: ['dn_pl'], pointIndices: [10, 11] }];
      return { denseDoc, denseBefore, denseAfter };
    };
    const denseTiming = expectGrowthUnder(
      '#173 remapPolylineConstraintsByGeometryMatch on n dense vertices',
      [4000, 16000],
      mkDenseMatch,
      ({ denseDoc, denseBefore, denseAfter }) => remapPolylineConstraintsByGeometryMatch(denseDoc, denseBefore, denseAfter),
      8,
    );
    const denseOut = denseTiming.result;
    expect((denseOut.constraints ?? [])[0].pointIndices).toEqual([9, 10]);

    const mkHub = (n: number): CadEntity[] =>
      Array.from({ length: n }, (_, i) => ({
        ...base,
        id: `hb_${i}`,
        type: 'line' as const,
        p1: pt(0, 0),
        p2: pt(Math.cos(i) * 10, Math.sin(i) * 10),
      }));
    // joinEntities builds its own lookup per call and returns new entities, so repeat runs do the whole join.
    const hubRes = joinEntities(mkHub(4000), 1e-3);
    expect(hubRes.joined.length).toBeGreaterThan(0);
    expectGrowthUnder('#173 joinEntities on an n-line hub', [1000, 4000], mkHub, (lines) => joinEntities(lines, 1e-3));
  });

  it('Round 43 regressions: curve TRIM/FILLET/CHAMFER/EXTEND/LENGTHEN pruning & corner inference, blank Dynamic Input Enter, bulk multi-polyline & plugin pruning, script UNDO & multi-cmd commits, and 2D KD-tree / hub / entmod perf', () => {
    const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
      resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);

    // 174. Round 43 (Claude P1-A & P1-B): Inferred LINE L-corner `(0,0)->(100,0)->(100,50)` + TRIM / FILLET R 10 / CHAMFER D 10 10 / EXTEND / LENGTHEN
    // preserves vertical leg, infers tangent+coincident on fillet arc and coincident on chamfer line, with ZERO collapse or drift!
    const buildCornerDoc = () => {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.settings.showConstraints = true;
      d.settings.autoDimConstraints = true;
      let st = startCommand('LINE', d, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), d, 1).nextState!;
      const r1 = handleCommandPoint(st, pt(100, 0), d, 1);
      d = solveConstraintsSafe(r1.docPatch!(d)).doc;
      const r2 = handleCommandPoint(r1.nextState!, pt(100, 50), d, 1);
      d = solveConstraintsSafe(r2.docPatch!(d)).doc;
      return d;
    };

    // 174a. TRIM on horizontal leg of inferred L-corner
    {
      let d = buildCornerDoc();
      const l1Id = d.entities[0].id;
      const l2Id = d.entities[1].id;
      d = { ...d, entities: [...d.entities, mkLine('cutter_v', 50, -10, 50, 10)] };
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(80, 0), d, 1);
      expect(tr.docPatch).toBeDefined();
      d = tr.docPatch!(d);
      const solved = solveConstraintsSafe(d);
      expect(solved.rolledBack).toBe(false);
      const l1 = solved.doc.entities.find((e): e is LineEntity => e.id === l1Id)!;
      const l2 = solved.doc.entities.find((e): e is LineEntity => e.id === l2Id)!;
      expect(l1.p1.x).toBeCloseTo(0, 5);
      expect(l1.p2.x).toBeCloseTo(50, 5);
      // Vertical leg stays untouched at x=100!
      expect(l2.p1.x).toBeCloseTo(100, 5);
      expect(l2.p1.y).toBeCloseTo(0, 5);
      expect(l2.p2.y).toBeCloseTo(50, 5);
    }

    // 174b. FILLET R=10 on inferred L-corner -> trims both legs, drops stale corner coincident, infers arc coincident + tangent!
    {
      let d = buildCornerDoc();
      const l1Id = d.entities[0].id;
      const l2Id = d.entities[1].id;
      let st = startCommand('FILLET', d, new Set()).nextState!;
      st = handleCommandInput(st, 'R', d, null, 1).nextState!;
      st = handleCommandInput(st, '10', d, null, 1).nextState!;
      st = handleCommandPoint(st, pt(20, 0), d, 1).nextState!;
      const fl = handleCommandPoint(st, pt(100, 40), d, 1);
      expect(fl.docPatch).toBeDefined();
      d = fl.docPatch!(d);
      const solved = solveConstraintsSafe(d);
      expect(solved.rolledBack).toBe(false);
      expect(solved.maxError).toBeLessThan(1e-4);
      const l1 = solved.doc.entities.find((e): e is LineEntity => e.id === l1Id)!;
      const l2 = solved.doc.entities.find((e): e is LineEntity => e.id === l2Id)!;
      const arc = solved.doc.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      expect(arc).toBeDefined();
      expect(l1.p2.x).toBeCloseTo(90, 4);
      expect(l2.p1.y).toBeCloseTo(10, 4);
      expect(arc.radius).toBeCloseTo(10, 4);
      expect(arc.center.x).toBeCloseTo(90, 4);
      expect(arc.center.y).toBeCloseTo(10, 4);
      const cons = solved.doc.constraints ?? [];
      expect(cons.filter((c) => c.kind === 'coincident' && c.entityIds.includes(arc.id)).length).toBe(2);
      expect(cons.filter((c) => c.kind === 'tangent' && c.entityIds.includes(arc.id)).length).toBe(2);
    }

    // 174c. CHAMFER D1=10 D2=10 on inferred L-corner -> drops stale corner coincident, adds chamfer coincident!
    {
      let d = buildCornerDoc();
      const l1Id = d.entities[0].id;
      const l2Id = d.entities[1].id;
      let st = startCommand('CHAMFER', d, new Set()).nextState!;
      st = handleCommandInput(st, 'D', d, null, 1).nextState!;
      st = handleCommandInput(st, '10', d, null, 1).nextState!;
      st = handleCommandInput(st, '10', d, null, 1).nextState!;
      st = handleCommandPoint(st, pt(20, 0), d, 1).nextState!;
      const ch = handleCommandPoint(st, pt(100, 40), d, 1);
      expect(ch.docPatch).toBeDefined();
      d = ch.docPatch!(d);
      const solved = solveConstraintsSafe(d);
      expect(solved.rolledBack).toBe(false);
      expect(solved.maxError).toBeLessThan(1e-4);
      const l1 = solved.doc.entities.find((e): e is LineEntity => e.id === l1Id)!;
      const l2 = solved.doc.entities.find((e): e is LineEntity => e.id === l2Id)!;
      const chamferLine = solved.doc.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== l1Id && e.id !== l2Id)!;
      expect(chamferLine).toBeDefined();
      expect(l1.p2.x).toBeCloseTo(90, 4);
      expect(l2.p1.y).toBeCloseTo(10, 4);
      const cons = solved.doc.constraints ?? [];
      expect(cons.filter((c) => c.kind === 'coincident' && c.entityIds.includes(chamferLine.id)).length).toBe(2);
    }

    // 174d. LENGTHEN on constrained L-corner horizontal leg drops stale corner coincident & keeps horizontal!
    {
      let d = buildCornerDoc();
      const l1Id = d.entities[0].id;
      const l2Id = d.entities[1].id;
      let st = startCommand('LENGTHEN', d, new Set()).nextState!;
      st = handleCommandInput(st, 'DE', d, null, 1).nextState!;
      st = handleCommandInput(st, '25', d, null, 1).nextState!;
      const lg = handleCommandPoint(st, pt(90, 0), d, 1);
      expect(lg.docPatch).toBeDefined();
      d = lg.docPatch!(d);
      const solved = solveConstraintsSafe(d);
      expect(solved.rolledBack).toBe(false);
      const l1 = solved.doc.entities.find((e): e is LineEntity => e.id === l1Id)!;
      const l2 = solved.doc.entities.find((e): e is LineEntity => e.id === l2Id)!;
      expect(l1.p2.x).toBeCloseTo(125, 4);
      expect(l2.p1.x).toBeCloseTo(100, 4);
    }

    // 175. Round 43 (GPT P1-1): Dimensioned LINE (distance=100) + TRIM at x=50, AND distance=50 + EXTEND to x=100
    // both drop the invalidated length constraint and persist after commit solve!
    {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [mkLine('dim_ln', 0, 0, 100, 0), mkLine('dim_cut', 50, -10, 50, 10)];
      d.constraints = [
        { id: 'dc_h', category: 'geometric', kind: 'horizontal', entityIds: ['dim_ln'] },
        { id: 'dc_d', category: 'dimensional', kind: 'distance', entityIds: ['dim_ln'], targetValue: 100, expression: '100' },
      ];
      const trSt = startCommand('TRIM', d, new Set()).nextState!;
      const trRes = handleCommandPoint(trSt, pt(80, 0), d, 1);
      expect(trRes.docPatch).toBeDefined();
      d = solveConstraintsSafe(trRes.docPatch!(d)).doc;
      const trimmed = d.entities.find((e): e is LineEntity => e.id === 'dim_ln')!;
      expect(trimmed.p2.x).toBeCloseTo(50, 5);
      expect((d.constraints ?? []).some((c) => c.kind === 'distance')).toBe(false);
      expect((d.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(true);

      // Now re-attach distance=50 and EXTEND back to a boundary at x=100
      d = {
        ...d,
        entities: [trimmed, mkLine('ext_bnd', 100, -10, 100, 10)],
        constraints: [
          ...(d.constraints ?? []),
          { id: 'dc_d50', category: 'dimensional', kind: 'distance', entityIds: ['dim_ln'], targetValue: 50, expression: '50' },
        ],
      };
      const exSt = startCommand('EXTEND', d, new Set()).nextState!;
      const exRes = handleCommandPoint(exSt, pt(45, 0), d, 1);
      expect(exRes.docPatch).toBeDefined();
      d = solveConstraintsSafe(exRes.docPatch!(d)).doc;
      const extended = d.entities.find((e): e is LineEntity => e.id === 'dim_ln')!;
      expect(extended.p2.x).toBeCloseTo(100, 5);
      expect((d.constraints ?? []).some((c) => c.kind === 'distance')).toBe(false);
      expect((d.constraints ?? []).some((c) => c.kind === 'horizontal')).toBe(true);
    }

    // 176. Round 43 (GPT P1-1 + Gemini P1-2): Same-count TRIM AND AutoLISP entmod cyclic shift on one mirrored
    // member of `symmetric` polylines drop `symmetric` cleanly without dragging the partner!
    {
      let d = createBlankDocument();
      const plL: PolylineEntity = { ...base, id: 'sym_l', type: 'polyline', vertices: [pt(-5, 0), pt(-15, 0), pt(-15, 10)], closed: false };
      const plR: PolylineEntity = { ...base, id: 'sym_r', type: 'polyline', vertices: [pt(5, 0), pt(15, 0), pt(15, 10)], closed: false };
      const axis = mkLine('sym_ax', 0, -20, 0, 20);
      const cut = mkLine('sym_cut', -7, -5, -7, 5);
      d.entities = [plL, plR, axis, cut];
      d.constraints = [
        { id: 'sym_c', category: 'geometric', kind: 'symmetric', entityIds: ['sym_l', 'sym_r', 'sym_ax'] },
        { id: 'sym_fix_ax', category: 'geometric', kind: 'fix', entityIds: ['sym_ax'] },
      ];
      const trSt = startCommand('TRIM', d, new Set()).nextState!;
      const trRes = handleCommandPoint(trSt, pt(-5.5, 0), d, 1);
      expect(trRes.docPatch).toBeDefined();
      d = solveConstraintsSafe(trRes.docPatch!(d)).doc;
      expect((d.constraints ?? []).some((c) => c.kind === 'symmetric')).toBe(false);
      const lAfter = d.entities.find((e): e is PolylineEntity => e.id === 'sym_l')!;
      const rAfter = d.entities.find((e): e is PolylineEntity => e.id === 'sym_r')!;
      expect(lAfter.vertices[0].x).toBeCloseTo(-7, 5);
      // Partner must NOT be dragged!
      expect(rAfter.vertices[0].x).toBeCloseTo(5, 5);

      // Cyclic shift via entmod on a closed symmetric triangle also drops `symmetric`!
      const cycDoc = createBlankDocument();
      const cL: PolylineEntity = { ...base, id: 'cs_l', type: 'polyline', vertices: [pt(-2, 0), pt(-10, 0), pt(-6, 8)], closed: true };
      const cR: PolylineEntity = { ...base, id: 'cs_r', type: 'polyline', vertices: [pt(2, 0), pt(10, 0), pt(6, 8)], closed: true };
      const cAx = mkLine('cs_ax', 0, -10, 0, 20);
      cycDoc.entities = [cR, cAx, cL];
      cycDoc.constraints = [{ id: 'cs_sym', category: 'geometric', kind: 'symmetric', entityIds: ['cs_l', 'cs_r', 'cs_ax'] }];
      const cycRes = runAutoLisp(
        `(setq e (entlast))
         (setq ed (entget e))
         (setq verts '())
         (setq rest '())
         (foreach p ed (if (= (car p) 10) (setq verts (append verts (list p))) (setq rest (append rest (list p)))))
         (entmod (append rest (append (cdr verts) (list (car verts)))))`,
        cycDoc,
      );
      expect(cycRes.error).toBeUndefined();
      expect((cycRes.doc.constraints ?? []).some((c) => c.kind === 'symmetric')).toBe(false);
    }

    // 177. Round 43 (GPT P1-2): Blank Dynamic Input Enter (`skipAutoDimLength: true, skipAutoDimAngle: true` + live preview)
    // preserves the active `parallel` preview without creating unwanted Auto-Dim constraints!
    {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.settings.autoDimConstraints = true;
      const refLine = mkLine('dyn_ref', 0, 0, 10, 10);
      d.entities = [refLine];
      let st = startCommand('LINE', d, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 20), d, 1).nextState!;
      const prev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 20)],
        basePoint: pt(0, 20),
        cursorWorld: pt(10, 30.2),
        snap: null,
        doc: d,
        zoom: 1,
        hoveredLine: refLine,
      });
      expect(prev.inferred.some((p) => p.kind === 'parallel')).toBe(true);
      const dx = prev.point.x - 0;
      const dy = prev.point.y - 20;
      const len = Math.hypot(dx, dy);
      const angDeg = ((Math.atan2(dy, dx) * RAD2DEG) % 360 + 360) % 360;
      const commitRes = handleCommandInput(st, `@${len}<${angDeg}`, d, prev.point, 1, undefined, {
        skipAutoDimLength: true,
        skipAutoDimAngle: true,
        inferredPreviews: prev.inferred,
      });
      expect(commitRes.docPatch).toBeDefined();
      const nextDoc = commitRes.docPatch!(d);
      const cons = nextDoc.constraints ?? [];
      expect(cons.some((c) => c.kind === 'parallel' && c.entityIds.includes('dyn_ref'))).toBe(true);
      expect(cons.some((c) => c.kind === 'distance' || c.kind === 'angle')).toBe(false);
    }

    // 178. Round 43 (GPT P1-3): Bulk multi-polyline simplification (`GEOMETRYDOCTOR`) sharing an unindexed `coincident`
    // remaps BOTH sides against pre-edit geometry, AND plugin commits deleting one constraint still remap surviving constraints!
    {
      const prevDoc = createBlankDocument();
      const plA: PolylineEntity = {
        ...base,
        id: 'bulk_a',
        type: 'polyline',
        vertices: [pt(0, 0), pt(2, 0.0005), pt(4, 0), pt(6, 0.0005), pt(8, 0), pt(10, 0)],
        closed: false,
      };
      const plB: PolylineEntity = {
        ...base,
        id: 'bulk_b',
        type: 'polyline',
        vertices: [pt(10, 0), pt(12, 0.0005), pt(14, 0), pt(16, 0.0005), pt(18, 0), pt(20, 0)],
        closed: false,
      };
      prevDoc.entities = [plA, plB];
      prevDoc.constraints = [
        { id: 'bulk_unidx', category: 'geometric', kind: 'coincident', entityIds: ['bulk_a', 'bulk_b'] },
        { id: 'bulk_del', category: 'geometric', kind: 'horizontal', entityIds: ['bulk_a'], pointIndices: [0, 1] },
        { id: 'bulk_surv', category: 'geometric', kind: 'coincident', entityIds: ['bulk_a', 'bulk_b'], pointIndices: [5, 0] },
      ];
      const gd = runGeometryDoctor(prevDoc, { simplifyTolerance: 0.01, autoFix: true });
      expect(gd.polylinesSimplified).toBe(2);
      // Simulate plugin deleting `bulk_del` in the same commit that simplified both polylines!
      const pluginNext = {
        ...gd.doc,
        constraints: (gd.doc.constraints ?? []).filter((c) => c.id !== 'bulk_del'),
      };
      const pruned = pruneStalePolylineTopologyConstraints(prevDoc, pluginNext, resolvePairFast);
      const unidx = (pruned.constraints ?? []).find((c) => c.id === 'bulk_unidx')!;
      const surv = (pruned.constraints ?? []).find((c) => c.id === 'bulk_surv')!;
      expect(unidx).toBeDefined();
      expect(unidx.pointIndices).toEqual([1, 0]);
      expect(surv).toBeDefined();
      expect(surv.pointIndices).toEqual([1, 0]);
    }

    // 179. Round 43 (Gemini P1-1): Multi-command AutoLISP `TRIM` + `MOVE` AND `(command "UNDO" 1)` preserve surviving constraints!
    {
      const d = createBlankDocument();
      const pl: PolylineEntity = { ...base, id: 'sc_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: false };
      const cut = mkLine('sc_cut', 5, -5, 5, 5);
      d.entities = [pl, cut];
      d.constraints = [{ id: 'sc_v', category: 'geometric', kind: 'vertical', entityIds: ['sc_pl'], pointIndices: [1, 2] }];
      const res = runAutoLisp(
        `(command "TRIM" '(2 0) "")
         (command "MOVE" '(10 5) "" '(0 0) '(50 0))`,
        d,
      );
      expect(res.error).toBeUndefined();
      // Step-by-step finalization preserved the vertical constraint on the moved trimmed polyline!
      expect((res.doc.constraints ?? []).some((c) => c.id === 'sc_v')).toBe(true);
      const plMoved = res.doc.entities.find((e): e is PolylineEntity => e.id === 'sc_pl')!;
      expect(plMoved.vertices[0].x).toBeCloseTo(55, 4);

      // Undoing inside AutoLISP restores original vertices AND original constraint intact!
      const undoRes = runAutoLisp(
        `(command "TRIM" '(2 0) "")
         (command "UNDO" 1)`,
        d,
        undefined,
        { undoStack: [], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: true },
      );
      expect(undoRes.error).toBeUndefined();
      expect((undoRes.doc.constraints ?? []).some((c) => c.id === 'sc_v')).toBe(true);
      const plUndone = undoRes.doc.entities.find((e): e is PolylineEntity => e.id === 'sc_pl')!;
      expect(plUndone.vertices[0].x).toBeCloseTo(0, 4);
    }

    // 180. Round 43 (Claude P2-2 + GPT P2-4 + Gemini P2-1): Adversarial worst-case performance:
    // (a) 16,000 vertices in two same-X bands inside 1e-3 (2D KD-tree defeats X-sorted bucket quadratic blowup)
    // (b) 16,000 spokes in `peditAdvanced` `join` BFS (swap-remove + opposite-endpoint queueing defeats O(N^2))
    // (c) 64,000-vertex constrained polyline `entmod` identity edit (O(V) identity fast-path)
    {
      // (a) Same-X two-band adversarial geometry match (`count` vertices; the test's own count is 16,000)
      const mkBand = (count: number) => {
        const bandVerts = Array.from({ length: count }, (_, i) => pt((i & 1) * 5e-4, i * 1e-2));
        const bandBefore: PolylineEntity = { ...base, id: 'band_pl', type: 'polyline', vertices: bandVerts, closed: false };
        const bandAfter: PolylineEntity = { ...bandBefore, vertices: bandVerts.slice(1) };
        const bandDoc = createBlankDocument();
        bandDoc.entities = [bandAfter];
        bandDoc.constraints = [{ id: 'band_h', category: 'geometric', kind: 'horizontal', entityIds: ['band_pl'], pointIndices: [10, 11] }];
        return { bandDoc, bandBefore, bandAfter };
      };
      const bandTiming = expectGrowthUnder(
        '#180a two-band geometry match on n vertices',
        [4000, 16000],
        mkBand,
        ({ bandDoc, bandBefore, bandAfter }) => remapPolylineConstraintsByGeometryMatch(bandDoc, bandBefore, bandAfter),
        8,
      );
      const bandOut = bandTiming.result;
      expect((bandOut.constraints ?? [])[0].pointIndices).toEqual([9, 10]);

      // (b) 16,000-spoke hub on `peditAdvanced` `join` (`count` spokes)
      const mkSpokes = (count: number) => {
        const spokeDoc = createBlankDocument();
        const seedPl: PolylineEntity = { ...base, id: 'sp_seed', type: 'polyline', vertices: [pt(-10, 0), pt(0, 0)], closed: false };
        const spokes: CadEntity[] = Array.from({ length: count }, (_, i) => ({
          ...base,
          id: `sp_${i}`,
          type: 'line' as const,
          p1: pt(0, 0),
          p2: pt(Math.cos(i) * 10 + 1, Math.sin(i) * 10 + 1),
        }));
        spokeDoc.entities = [seedPl, ...spokes];
        return { spokeDoc, seedPl, spokeIds: spokes.map((s) => s.id) };
      };
      const spokeTiming = expectGrowthUnder(
        '#180b PEDIT Join BFS over an n-spoke hub',
        [4000, 16000],
        mkSpokes,
        ({ spokeDoc, seedPl, spokeIds }) => peditAdvanced(spokeDoc, seedPl, { kind: 'join', candidateIds: spokeIds }),
        12,
      );
      const spokeOut = spokeTiming.result;
      expect(spokeOut.entity).not.toBeNull();

      // (c) 64,000-vertex constrained polyline `entmod` identity color edit (`count` vertices)
      const mkEntmodDoc = (count: number) => {
        const bigVerts = Array.from({ length: count }, (_, i) => pt(i, 0));
        const bigPl: PolylineEntity = { ...base, id: 'big_pl', type: 'polyline', vertices: bigVerts, closed: false };
        const bigDoc = createBlankDocument();
        bigDoc.entities = [bigPl];
        bigDoc.constraints = [{ id: 'big_h', category: 'geometric', kind: 'horizontal', entityIds: ['big_pl'], pointIndices: [0, 1] }];
        return bigDoc;
      };
      const entmodTiming = expectGrowthUnder(
        '#180c entmod identity edit on an n-vertex constrained polyline',
        [16000, 64000],
        mkEntmodDoc,
        (bigDoc) =>
          runAutoLisp(
            `(setq ed (entget (entlast)))
         (entmod (cons '(62 . 1) ed))`,
            bigDoc,
          ),
        8,
      );
      const bigRes = entmodTiming.result;
      expect(bigRes.error).toBeUndefined();
      expect((bigRes.doc.constraints ?? []).length).toBe(1);
    }
  });

  it('Round 44 regressions: finite-segment tangent pruning, split-TRIM constraint transfer, clockwise LENGTHEN arc, 1-entity Arc H/V & explicit-index pruning, polyline EXTEND & line-arc FILLET orientation, small-fillet disjoint endpoints, circle->arc unindexed center pinning, RESTORECORNER/FILLETRAD FIX & pruning, and Euclidean KD-tree pruning', () => {
    // 181. Round 44 (Claude P1 + GPT P1-1): Shortening a curve past its tangent contact via FILLET / LENGTHEN / TRIM
    // prunes the invalidated `tangent` constraint instead of dragging the neighboring circle!
    {
      // 181a. FILLET R=40 exact Claude repro
      let d = createBlankDocument();
      const lnL = mkLine('t_L', -25, 10, 30, 10);
      const cirC = mkCircle('t_C', 0, 0, 10);
      const lnM = mkLine('t_M', -25, 10, -25, 80);
      d.entities = [lnL, cirC, lnM];
      d.constraints = [{ id: 't_tan', category: 'geometric', kind: 'tangent', entityIds: ['t_L', 't_C'] }];
      let st = startCommand('FILLET', d, new Set()).nextState!;
      st = handleCommandInput(st, 'R', d, null, 1).nextState!;
      st = handleCommandInput(st, '40', d, null, 1).nextState!;
      st = handleCommandPoint(st, pt(25, 10), d, 1).nextState!;
      const fl = handleCommandPoint(st, pt(-25, 70), d, 1);
      expect(fl.docPatch).toBeDefined();
      const next = fl.docPatch!(d);
      const scope = computeSolveScope(d, next);
      const solved = solveConstraintsSafe(next, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
      expect(solved.rolledBack).toBe(false);
      const cAfter = solved.doc.entities.find((e): e is CircleEntity => e.id === 't_C')!;
      expect(cAfter.center.x).toBeCloseTo(0, 5);
      expect(cAfter.center.y).toBeCloseTo(0, 5);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 't_tan')).toBe(false);

      // 181b. LENGTHEN DE -15 exact Claude repro
      let ld = createBlankDocument();
      ld.entities = [mkLine('lg_L', -10, 10, 30, 10), mkCircle('lg_C', 0, 0, 10)];
      ld.constraints = [{ id: 'lg_tan', category: 'geometric', kind: 'tangent', entityIds: ['lg_L', 'lg_C'] }];
      let lSt = startCommand('LENGTHEN', ld, new Set()).nextState!;
      lSt = handleCommandInput(lSt, 'DE', ld, null, 1).nextState!;
      lSt = handleCommandInput(lSt, '-15', ld, null, 1).nextState!;
      const lRes = handleCommandPoint(lSt, pt(-8, 10), ld, 1);
      expect(lRes.docPatch).toBeDefined();
      const lNext = lRes.docPatch!(ld);
      const lSolved = solveConstraintsSafe(lNext);
      const lcAfter = lSolved.doc.entities.find((e): e is CircleEntity => e.id === 'lg_C')!;
      expect(lcAfter.center.x).toBeCloseTo(0, 5);
      expect(lcAfter.center.y).toBeCloseTo(0, 5);
      expect((lSolved.doc.constraints ?? []).some((c) => c.id === 'lg_tan')).toBe(false);

      // 181c. TRIM exact GPT repro: line (0,0)->(10,0), circle (0,5) r=5, cutter at x=4, trim at (2,0)
      let td = createBlankDocument();
      td.entities = [mkLine('tr_L', 0, 0, 10, 0), mkCircle('tr_C', 0, 5, 5), mkLine('tr_cut', 4, -2, 4, 2)];
      td.constraints = [{ id: 'tr_tan', category: 'geometric', kind: 'tangent', entityIds: ['tr_L', 'tr_C'] }];
      const tSt = startCommand('TRIM', td, new Set()).nextState!;
      const tRes = handleCommandPoint(tSt, pt(2, 0), td, 1);
      expect(tRes.docPatch).toBeDefined();
      const tNext = tRes.docPatch!(td);
      const tSolved = solveConstraintsSafe(tNext);
      const tcAfter = tSolved.doc.entities.find((e): e is CircleEntity => e.id === 'tr_C')!;
      expect(tcAfter.center.x).toBeCloseTo(0, 5);
      expect(tcAfter.center.y).toBeCloseTo(5, 5);
      expect((tSolved.doc.constraints ?? []).some((c) => c.id === 'tr_tan')).toBe(false);
    }

    // 182. Round 44 (GPT P1-2 + Claude P2-1): Split TRIM in the middle of a constrained line transfers surviving
    // far-end coincident onto the second piece AND preserves `horizontal` on both pieces!
    {
      let d = createBlankDocument();
      const lnA = mkLine('sp_A', 0, 0, 100, 0);
      const lnB = mkLine('sp_B', 100, 0, 100, 40);
      const cut1 = mkLine('sp_c1', 30, -10, 30, 10);
      const cut2 = mkLine('sp_c2', 70, -10, 70, 10);
      d.entities = [lnA, lnB, cut1, cut2];
      d.constraints = [
        { id: 'sp_h', category: 'geometric', kind: 'horizontal', entityIds: ['sp_A'] },
        { id: 'sp_co', category: 'geometric', kind: 'coincident', entityIds: ['sp_A', 'sp_B'], pointIndices: [1, 0] },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(50, 0), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = tr.docPatch!(d);
      const solved = solveConstraintsSafe(next);
      expect(solved.rolledBack).toBe(false);
      const rightPiece = solved.doc.entities.find(
        (e): e is LineEntity => e.type === 'line' && e.id !== 'sp_A' && e.id !== 'sp_B' && e.id !== 'sp_c1' && e.id !== 'sp_c2',
      )!;
      expect(rightPiece).toBeDefined();
      expect(rightPiece.p1.x).toBeCloseTo(70, 5);
      expect(rightPiece.p2.x).toBeCloseTo(100, 5);
      const co = (solved.doc.constraints ?? []).find((c) => c.id === 'sp_co')!;
      expect(co).toBeDefined();
      expect(co.entityIds).toEqual([rightPiece.id, 'sp_B']);
      expect(co.pointIndices).toEqual([1, 0]);
      // Horizontal preserved on BOTH surviving pieces!
      expect((solved.doc.constraints ?? []).filter((c) => c.kind === 'horizontal').length).toBe(2);
    }

    // 183. Round 44 (GPT P1-3): LENGTHEN Delta 5 on a clockwise radius-10 arc `(10,0)->(0,-10)` clicked near `(10,0)`
    // extends the clicked end `(10,0)`, drops its coincidence, and preserves the far end `(0,-10)` and its coincidence!
    {
      let d = createBlankDocument();
      const cwArc: ArcEntity = {
        ...base,
        id: 'cw_arc',
        type: 'arc',
        center: pt(0, 0),
        radius: 10,
        startAngle: 0,
        endAngle: (3 * Math.PI) / 2,
        clockwise: true,
      };
      const ptStart: PointEntity = { ...base, id: 'cw_p0', type: 'point', position: pt(10, 0) };
      const ptEnd: PointEntity = { ...base, id: 'cw_p1', type: 'point', position: pt(0, -10) };
      d.entities = [cwArc, ptStart, ptEnd];
      d.constraints = [
        { id: 'cw_c0', category: 'geometric', kind: 'coincident', entityIds: ['cw_arc', 'cw_p0'], pointIndices: [0, 0] },
        { id: 'cw_c1', category: 'geometric', kind: 'coincident', entityIds: ['cw_arc', 'cw_p1'], pointIndices: [1, 0] },
      ];
      let st = startCommand('LENGTHEN', d, new Set()).nextState!;
      st = handleCommandInput(st, 'DE', d, null, 1).nextState!;
      st = handleCommandInput(st, '5', d, null, 1).nextState!;
      const lg = handleCommandPoint(st, pt(10, -0.5), d, 1);
      expect(lg.docPatch).toBeDefined();
      const next = lg.docPatch!(d);
      const solved = solveConstraintsSafe(next);
      expect(solved.rolledBack).toBe(false);
      const arcAfter = solved.doc.entities.find((e): e is ArcEntity => e.id === 'cw_arc')!;
      const eps = arcEndpoints(arcAfter);
      // Far end (0, -10) stays fixed and retains its coincidence!
      expect(eps.end.x).toBeCloseTo(0, 4);
      expect(eps.end.y).toBeCloseTo(-10, 4);
      // Clicked end (10, 0) extended by 5 units (0.5 rad CCW on the clockwise arc)!
      expect(eps.start.x).toBeCloseTo(10 * Math.cos(0.5), 4);
      expect(eps.start.y).toBeCloseTo(10 * Math.sin(0.5), 4);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 'cw_c0')).toBe(false);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 'cw_c1')).toBe(true);
    }

    // 184. Round 44 (Gemini P1): 1-entity GCHORIZONTAL on semicircular Arc + TRIM to [0, pi/2] drops chord horizontal
    // instead of shrinking arc radius to 7.071, AND explicit [0, 2] horizontalDist drops when start moves!
    {
      let d = createBlankDocument();
      const semi: ArcEntity = {
        ...base,
        id: 'ah_arc',
        type: 'arc',
        center: pt(0, 0),
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI,
        clockwise: false,
      };
      const cut = mkLine('ah_cut', 0, -2, 0, 12);
      d.entities = [semi, cut];
      d.constraints = [
        { id: 'ah_h', category: 'geometric', kind: 'horizontal', entityIds: ['ah_arc'] },
        { id: 'ah_dx', category: 'dimensional', kind: 'horizontalDist', entityIds: ['ah_arc'], pointIndices: [1, 2], targetValue: 10, expression: '10' },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(-7, 7), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = tr.docPatch!(d);
      const solved = solveConstraintsSafe(next);
      expect(solved.rolledBack).toBe(false);
      const aAfter = solved.doc.entities.find((e): e is ArcEntity => e.id === 'ah_arc')!;
      expect(aAfter.radius).toBeCloseTo(10, 5);
      expect(aAfter.startAngle).toBeCloseTo(0, 4);
      expect(aAfter.endAngle).toBeCloseTo(Math.PI / 2, 4);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 'ah_h')).toBe(false);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 'ah_dx')).toBe(false);
    }

    // 185. Round 44 (GPT P2-1 + Gemini P2-2): EXTEND on polyline preserves GCHORIZONTAL on extended segment while dropping
    // DCDISTANCE, AND line-arc FILLET preserves original line p1->p2 orientation so DCANGLE survives!
    {
      let pd = createBlankDocument();
      const pl: PolylineEntity = { ...base, id: 'ex_pl', type: 'polyline', vertices: [pt(0, 0), pt(0, 20), pt(50, 20)], closed: false };
      const bnd = mkLine('ex_bnd', 70, 0, 70, 40);
      pd.entities = [pl, bnd];
      pd.constraints = [
        { id: 'ex_h', category: 'geometric', kind: 'horizontal', entityIds: ['ex_pl'], pointIndices: [1, 2] },
        { id: 'ex_d', category: 'dimensional', kind: 'distance', entityIds: ['ex_pl'], pointIndices: [1, 2], targetValue: 50, expression: '50' },
      ];
      const exSt = startCommand('EXTEND', pd, new Set()).nextState!;
      const exRes = handleCommandPoint(exSt, pt(45, 20), pd, 1);
      expect(exRes.docPatch).toBeDefined();
      const exNext = solveConstraintsSafe(exRes.docPatch!(pd)).doc;
      const plAfter = exNext.entities.find((e): e is PolylineEntity => e.id === 'ex_pl')!;
      expect(plAfter.vertices[2].x).toBeCloseTo(70, 5);
      expect((exNext.constraints ?? []).some((c) => c.id === 'ex_h')).toBe(true);
      expect((exNext.constraints ?? []).some((c) => c.id === 'ex_d')).toBe(false);

      // Line-arc FILLET preserves p1->p2 orientation and keeps 0° DCANGLE!
      let laDoc = createBlankDocument();
      const ln = mkLine('la_ln', -20, 0, 20, 0);
      const semi: ArcEntity = {
        ...base,
        id: 'la_arc',
        type: 'arc',
        center: pt(0, 0),
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI,
        clockwise: false,
      };
      laDoc.entities = [ln, semi];
      laDoc.constraints = [
        { id: 'la_ang', category: 'dimensional', kind: 'angle', entityIds: ['la_ln'], targetValue: 0, expression: '0' },
      ];
      let fSt = startCommand('FILLET', laDoc, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', laDoc, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '2', laDoc, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(17, 0), laDoc, 1).nextState!;
      const fRes = handleCommandPoint(fSt, pt(7.07, 7.07), laDoc, 1);
      expect(fRes.docPatch).toBeDefined();
      const laNext = solveConstraintsSafe(fRes.docPatch!(laDoc)).doc;
      const lnAfter = laNext.entities.find((e): e is LineEntity => e.id === 'la_ln')!;
      expect(lnAfter.p2.x).toBeGreaterThan(lnAfter.p1.x);
      expect((laNext.constraints ?? []).some((c) => c.id === 'la_ang')).toBe(true);
    }

    // 186. Round 44 (Gemini P2-3 & P2-4): Small CHAMFER D=0.005 binds DISJOINT bridge endpoints 0 and 1,
    // AND TRIM converting circle -> arc pins unindexed radial-cutter coincident to explicit center index [2, 0]!
    {
      let smDoc = createBlankDocument();
      smDoc.settings.inferConstraints = true;
      smDoc.entities = [mkLine('sm_l1', 0, 0, 1, 0), mkLine('sm_l2', 1, 0, 1, 1)];
      let st = startCommand('CHAMFER', smDoc, new Set()).nextState!;
      st = handleCommandInput(st, 'D', smDoc, null, 1).nextState!;
      st = handleCommandInput(st, '0.005', smDoc, null, 1).nextState!;
      st = handleCommandInput(st, '0.005', smDoc, null, 1).nextState!;
      st = handleCommandPoint(st, pt(0.2, 0), smDoc, 0.05).nextState!;
      const ch = handleCommandPoint(st, pt(1, 0.8), smDoc, 0.05);
      expect(ch.docPatch).toBeDefined();
      const smNext = ch.docPatch!(smDoc);
      const bridge = smNext.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== 'sm_l1' && e.id !== 'sm_l2')!;
      const bridgeCoincs = (smNext.constraints ?? []).filter((c) => c.kind === 'coincident' && c.entityIds.includes(bridge.id));
      expect(bridgeCoincs.length).toBe(2);
      const bridgeIndices = bridgeCoincs.map((c) => c.pointIndices![c.entityIds.indexOf(bridge.id)]).sort();
      expect(bridgeIndices).toEqual([0, 1]);

      // Circle -> Arc TRIM pins unindexed radial-cutter coincident to center index 2!
      let cDoc = createBlankDocument();
      cDoc.entities = [
        mkCircle('ca_c', 0, 0, 50),
        mkLine('ca_r1', 0, 0, 50, 0),
        mkLine('ca_r2', 0, 0, 0, 50),
      ];
      cDoc.constraints = [{ id: 'ca_co', category: 'geometric', kind: 'coincident', entityIds: ['ca_c', 'ca_r1'] }];
      const cSt = startCommand('TRIM', cDoc, new Set()).nextState!;
      const cRes = handleCommandPoint(cSt, pt(35, 35), cDoc, 2);
      expect(cRes.docPatch).toBeDefined();
      const cNext = cRes.docPatch!(cDoc);
      const pinned = (cNext.constraints ?? []).find((c) => c.id === 'ca_co')!;
      expect(pinned.pointIndices).toEqual([2, 0]);
    }

    // 187. Round 44 (Gemini P2-5): RESTORECORNER and FILLETRAD honor FIX constraints and prune stale DCRADIUS!
    {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [mkLine('rc_l1', 0, 0, 100, 0), mkLine('rc_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', d, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', d, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', d, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), d, 1).nextState!;
      d = handleCommandPoint(fSt, pt(100, 80), d, 1).docPatch!(d);
      const arc = d.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      // Add DCRADIUS=10 on the fillet arc, then run FILLETRAD -> 20
      d = {
        ...d,
        constraints: [
          ...(d.constraints ?? []),
          { id: 'rc_rad', category: 'dimensional', kind: 'radius', entityIds: [arc.id], targetValue: 10, expression: '10' },
        ],
      };
      let frSt = startCommand('FILLETRAD', d, new Set([arc.id])).nextState!;
      const frRes = handleCommandInput(frSt, '20', d, null, 1);
      expect(frRes.docPatch).toBeDefined();
      const d20 = solveConstraintsSafe(frRes.docPatch!(d)).doc;
      const arc20 = d20.entities.find((e): e is ArcEntity => e.id === arc.id)!;
      expect(arc20.radius).toBeCloseTo(20, 4);
      expect((d20.constraints ?? []).some((c) => c.id === 'rc_rad')).toBe(false);

      // Adding FIX on rc_l1 must block BOTH FILLETRAD and RESTORECORNER!
      const dFixed = {
        ...d20,
        constraints: [...(d20.constraints ?? []), { id: 'rc_fix', category: 'geometric' as const, kind: 'fix' as const, entityIds: ['rc_l1'] }],
      };
      const rcBlocked = startCommand('RESTORECORNER', dFixed, new Set([arc.id]));
      expect(rcBlocked.docPatch).toBeUndefined();
      expect(rcBlocked.logs?.some((l) => /FIX/i.test(l))).toBe(true);
    }

    // 188. Round 44 (GPT P2-3): Adversarial diagonal non-matching 16,000-vertex KD-tree search prunes in O(1) per query (< 60ms, down from 492ms)!
    {
      const mkDiag = (n: number) => ({
        src: Array.from({ length: n }, (_, i) => pt((i / n) * 0.005e-6, (i / n) * 0.005e-6)),
        dst: Array.from({ length: n }, (_, i) => pt(0.75e-6 + (i / n) * 0.2e-6, 0.75e-6 + (i / n) * 0.2e-6)),
      });
      // findUniqueVertexMatchMap builds its KD-tree per call (no module-level cache), so repeat runs redo the search.
      const { src, dst } = mkDiag(16000);
      expect(findUniqueVertexMatchMap(src, dst, 1e-6).size).toBe(0);
      // O(1) pruning per query grows linearly; without pruning every query visits every vertex (quadratic).
      expectGrowthUnder('#188 KD-tree diagonal non-matching search on n vertices', [4000, 16000], mkDiag, (x) =>
        findUniqueVertexMatchMap(x.src, x.dst, 1e-6),
      );
    }
  });

  it('Round 45 regressions: entitySolvePoints arc rotation & spline check, split-TRIM explicit Arc [1,2]/[2,1], FILLETRAD tangent retention & no-op dedup, slightly-unsatisfied LENGTHEN & segment-follower tangent parity, polyline split-TRIM & shortened-bulge tangent, typed Ctrl+Enter suppression, PEDIT DECURVE tangent pruning & BREAK FIX guard', () => {
    // 189. Round 45 (Gemini P1-1 + GPT P2-1 + Claude P3-2):
    // (a) `hasExceededMaxDisplacement` detects pure in-place Arc rotation AND Spline displacement!
    {
      const a0: ArcEntity = { ...base, id: 'rot_a', type: 'arc', center: pt(0, 0), radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false };
      const aRot: ArcEntity = { ...a0, startAngle: Math.PI / 4, endAngle: (3 * Math.PI) / 4 };
      expect(hasExceededMaxDisplacement([a0], [aRot], 1e-3)).toBe(true);
      const sp0: CadEntity = { ...base, id: 'rot_sp', type: 'spline', points: [pt(0, 0), pt(10, 0), pt(20, 10)], closed: false };
      const spMoved: CadEntity = { ...sp0, points: [pt(0, 0), pt(15, 0), pt(20, 10)] };
      expect(hasExceededMaxDisplacement([sp0], [spMoved], 1e-3)).toBe(true);
    }
    // (b) Gemini exact split-Arc [2,1] H/V repro: must NOT misbind onto pieces[0]'s horizontal chord or rotate it 81°!
    {
      let d = createBlankDocument();
      const arcA: ArcEntity = {
        ...base,
        id: 'ga_arc',
        type: 'arc',
        center: pt(0, 0),
        radius: 10,
        startAngle: 0.45 * Math.PI,
        endAngle: 2 * Math.PI,
        clockwise: false,
      };
      const c1 = mkLine('ga_c1', 0, 0, 15 * Math.cos(0.55 * Math.PI), 15 * Math.sin(0.55 * Math.PI));
      const c2 = mkLine('ga_c2', 0, 0, 15 * Math.cos(1.25 * Math.PI), 15 * Math.sin(1.25 * Math.PI));
      d.entities = [arcA, c1, c2];
      d.constraints = [{ id: 'ga_h', category: 'geometric', kind: 'horizontal', entityIds: ['ga_arc'], pointIndices: [2, 1] }];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(-10, 0), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = tr.docPatch!(d);
      const solved = solveConstraintsSafe(next);
      expect(solved.rolledBack).toBe(false);
      const p0 = solved.doc.entities.find((e): e is ArcEntity => e.id === 'ga_arc')!;
      // Piece 0 stays at [0.45pi, 0.55pi] — NEVER rotated by 81°!
      expect(p0.startAngle).toBeCloseTo(0.45 * Math.PI, 4);
      expect(p0.endAngle).toBeCloseTo(0.55 * Math.PI, 4);
      // And [2, 1] transferred onto piece 1 (which still has end=(10,0) and center=(0,0))!
      const p1 = solved.doc.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== 'ga_arc')!;
      const hCon = (solved.doc.constraints ?? []).find((c) => c.id === 'ga_h')!;
      expect(hCon.entityIds).toEqual([p1.id]);
    }
    // (c) GPT P2-1: 0..180° arc with [1,2] distance=10 + horizontal cut at 60° and 120° transfers BOTH to 120..180° piece!
    {
      let d = createBlankDocument();
      const semi: ArcEntity = { ...base, id: 'sa_arc', type: 'arc', center: pt(0, 0), radius: 10, startAngle: 0, endAngle: Math.PI, clockwise: false };
      const c1 = mkLine('sa_c1', 0, 0, 15 * Math.cos(Math.PI / 3), 15 * Math.sin(Math.PI / 3));
      const c2 = mkLine('sa_c2', 0, 0, 15 * Math.cos((2 * Math.PI) / 3), 15 * Math.sin((2 * Math.PI) / 3));
      d.entities = [semi, c1, c2];
      d.constraints = [
        { id: 'sa_d', category: 'dimensional', kind: 'distance', entityIds: ['sa_arc'], pointIndices: [1, 2], targetValue: 10, expression: '10' },
        { id: 'sa_h', category: 'geometric', kind: 'horizontal', entityIds: ['sa_arc'], pointIndices: [1, 2] },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(0, 10), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = solveConstraintsSafe(tr.docPatch!(d)).doc;
      const p1 = next.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== 'sa_arc')!;
      expect(p1).toBeDefined();
      expect((next.constraints ?? []).find((c) => c.id === 'sa_d')?.entityIds).toEqual([p1.id]);
      expect((next.constraints ?? []).find((c) => c.id === 'sa_h')?.entityIds).toEqual([p1.id]);
    }

    // 190. Round 45 (Claude P2 + GPT P1-2 + Gemini P2-1): FILLETRAD preserves BOTH coincident AND BOTH tangent
    // constraints across radius changes (10->15, 10->5) AND does not duplicate constraints on same-radius no-op!
    {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.entities = [mkLine('fr_l1', 0, 0, 100, 0), mkLine('fr_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', d, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', d, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', d, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), d, 1).nextState!;
      d = handleCommandPoint(fSt, pt(100, 80), d, 1).docPatch!(d);
      const arc = d.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      expect((d.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);
      expect((d.constraints ?? []).filter((c) => c.kind === 'tangent').length).toBe(2);

      for (const nextR of [15, 5]) {
        const st = startCommand('FILLETRAD', d, new Set([arc.id])).nextState!;
        const res = handleCommandInput(st, String(nextR), d, null, 1);
        expect(res.docPatch).toBeDefined();
        d = solveConstraintsSafe(res.docPatch!(d)).doc;
        const curArc = d.entities.find((e): e is ArcEntity => e.id === arc.id)!;
        expect(curArc.radius).toBeCloseTo(nextR, 4);
        expect((d.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);
        expect((d.constraints ?? []).filter((c) => c.kind === 'tangent').length).toBe(2);
      }
      // Same-radius no-op does not push an empty undo entry or duplicate constraints!
      const noopSt = startCommand('FILLETRAD', d, new Set([arc.id])).nextState!;
      const noopRes = handleCommandInput(noopSt, '5', d, null, 1);
      expect(noopRes.docPatch).toBeUndefined();
      expect(noopRes.pushUndo).toBeFalsy();
      expect((d.constraints ?? []).filter((c) => c.kind === 'coincident').length).toBe(2);
      expect((d.constraints ?? []).filter((c) => c.kind === 'tangent').length).toBe(2);
    }

    // 191. Round 45 (GPT P1-1 + GPT P2-3):
    // (a) LENGTHEN on line with slightly-unsatisfied tangent to circle (0, 0.01) drops worsened tangent (circle never dragged!)
    {
      let d = createBlankDocument();
      d.entities = [mkLine('us_L', -10, 10, 30, 10), mkCircle('us_C', 0, 0.01, 10)];
      d.constraints = [{ id: 'us_tan', category: 'geometric', kind: 'tangent', entityIds: ['us_L', 'us_C'] }];
      let st = startCommand('LENGTHEN', d, new Set()).nextState!;
      st = handleCommandInput(st, 'DE', d, null, 1).nextState!;
      st = handleCommandInput(st, '-15', d, null, 1).nextState!;
      const lg = handleCommandPoint(st, pt(-8, 10), d, 1);
      expect(lg.docPatch).toBeDefined();
      const next = lg.docPatch!(d);
      const solved = solveConstraintsSafe(next);
      const cAfter = solved.doc.entities.find((e): e is CircleEntity => e.id === 'us_C')!;
      expect(cAfter.center.x).toBeCloseTo(0, 5);
      expect(cAfter.center.y).toBeCloseTo(0.01, 5);
      expect((solved.doc.constraints ?? []).some((c) => c.id === 'us_tan')).toBe(false);
    }
    // (b) Unit semicircle [0, pi] tangent to (-100,1)->(100,1) ([arc, line] order!) + LENGTHEN DE -1.5709963268 succeeds!
    {
      let d = createBlankDocument();
      const uArc: ArcEntity = { ...base, id: 'ua_a', type: 'arc', center: pt(0, 0), radius: 1, startAngle: 0, endAngle: Math.PI, clockwise: false };
      const uLn = mkLine('ua_l', -100, 1, 100, 1);
      d.entities = [uArc, uLn];
      d.constraints = [{ id: 'ua_tan', category: 'geometric', kind: 'tangent', entityIds: ['ua_a', 'ua_l'] }];
      let st = startCommand('LENGTHEN', d, new Set()).nextState!;
      st = handleCommandInput(st, 'DE', d, null, 1).nextState!;
      st = handleCommandInput(st, '-1.5709963268', d, null, 1).nextState!;
      const lg = handleCommandPoint(st, pt(-1, 0), d, 0.2);
      expect(lg.docPatch).toBeDefined();
      const next = solveConstraintsSafe(lg.docPatch!(d)).doc;
      expect((next.constraints ?? []).some((c) => c.id === 'ua_tan')).toBe(false);
    }

    // 192. Round 45 (GPT P1-3): Polyline split-TRIM transfers surviving horizontal + far-end coincident to piece1,
    // AND trimming a bulged polyline stub keeps `tangent` when the contact point survives!
    {
      let d = createBlankDocument();
      const pl: PolylineEntity = { ...base, id: 'ps_pl', type: 'polyline', vertices: [pt(0, 0), pt(80, 0), pt(100, 0)], closed: false };
      const nb = mkLine('ps_nb', 100, 0, 100, 20);
      const c1 = mkLine('ps_c1', 30, -10, 30, 10);
      const c2 = mkLine('ps_c2', 70, -10, 70, 10);
      d.entities = [pl, nb, c1, c2];
      d.constraints = [
        { id: 'ps_h', category: 'geometric', kind: 'horizontal', entityIds: ['ps_pl'], pointIndices: [1, 2] },
        { id: 'ps_co', category: 'geometric', kind: 'coincident', entityIds: ['ps_pl', 'ps_nb'], pointIndices: [2, 0] },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(50, 0), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = solveConstraintsSafe(tr.docPatch!(d)).doc;
      const p1 = next.entities.find((e): e is PolylineEntity => e.type === 'polyline' && e.id !== 'ps_pl')!;
      expect(p1).toBeDefined();
      expect((next.constraints ?? []).find((c) => c.id === 'ps_h')?.entityIds).toEqual([p1.id]);
      expect((next.constraints ?? []).find((c) => c.id === 'ps_co')?.entityIds).toEqual([p1.id, 'ps_nb']);

      // Shortened bulged polyline edge keeps tangent when contact point (0,-10) survives!
      let bd = createBlankDocument();
      const bpl: PolylineEntity = {
        ...base,
        id: 'bt_pl',
        type: 'polyline',
        vertices: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0 }],
        closed: false,
      };
      const cir = mkCircle('bt_c', 0, -12, 2);
      const cut = mkLine('bt_cut', -5, -15, -5, 5);
      bd.entities = [bpl, cir, cut];
      bd.constraints = [{ id: 'bt_tan', category: 'geometric', kind: 'tangent', entityIds: ['bt_pl', 'bt_c'], pointIndices: [0, 0] }];
      const bSt = startCommand('TRIM', bd, new Set()).nextState!;
      const bTr = handleCommandPoint(bSt, pt(-9, -4.3), bd, 1);
      expect(bTr.docPatch).toBeDefined();
      const bNext = solveConstraintsSafe(bTr.docPatch!(bd)).doc;
      expect((bNext.constraints ?? []).some((c) => c.id === 'bt_tan')).toBe(true);
    }

    // 193. Round 45 (GPT P2-2 + Gemini P2-2c): Typed Dynamic Input Ctrl+Enter (`suppressConstraints: true`) adds ZERO constraints!
    {
      let d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.settings.autoDimConstraints = true;
      let st = startCommand('LINE', d, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), d, 1).nextState!;
      const rDirect = handleCommandInput(st, '10', d, pt(20, 0), 1, undefined, { suppressConstraints: true });
      expect(rDirect.docPatch).toBeDefined();
      expect((rDirect.docPatch!(d).constraints ?? []).length).toBe(0);
      const rPolar = handleCommandInput(st, '@10<0', d, pt(20, 0), 1, undefined, { suppressConstraints: true });
      expect(rPolar.docPatch).toBeDefined();
      expect((rPolar.docPatch!(d).constraints ?? []).length).toBe(0);
    }

    // 194. Round 45 (Gemini P2-2a & P2-2b): PEDIT DECURVE drops invalidated tangent without dragging circle,
    // AND BREAK / BREAKATPOINT reject FIX-constrained objects!
    {
      let d = createBlankDocument();
      const bpl: PolylineEntity = {
        ...base,
        id: 'pd_pl',
        type: 'polyline',
        vertices: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0 }],
        closed: false,
      };
      const cir = mkCircle('pd_c', 0, -12, 2);
      d.entities = [bpl, cir];
      d.constraints = [{ id: 'pd_tan', category: 'geometric', kind: 'tangent', entityIds: ['pd_pl', 'pd_c'], pointIndices: [0, 0] }];
      const st = startCommand('PEDIT', d, new Set(['pd_pl'])).nextState!;
      const decRes = handleCommandInput(st, 'D', d, null, 1);
      expect(decRes.docPatch).toBeDefined();
      const decDoc = solveConstraintsSafe(decRes.docPatch!(d)).doc;
      expect((decDoc.constraints ?? []).some((c) => c.id === 'pd_tan')).toBe(false);
      expect(decDoc.entities.find((e): e is CircleEntity => e.id === 'pd_c')!.center.y).toBeCloseTo(-12, 5);

      // BREAK and BREAKATPOINT respect FIX!
      let fd = createBlankDocument();
      fd.entities = [mkLine('fx_ln', 0, 0, 100, 0)];
      fd.constraints = [{ id: 'fx_c', category: 'geometric', kind: 'fix', entityIds: ['fx_ln'] }];
      const brSt = startCommand('BREAK', fd, new Set()).nextState!;
      const brRes = handleCommandPoint(brSt, pt(50, 0), fd, 1);
      expect(brRes.logs?.some((l) => /FIX/i.test(l))).toBe(true);
      const bapSt = startCommand('BREAKATPOINT', fd, new Set()).nextState!;
      const bapRes = handleCommandPoint(bapSt, pt(50, 0), fd, 1);
      expect(bapRes.docPatch).toBeUndefined();
      expect(bapRes.logs?.some((l) => /FIX/i.test(l))).toBe(true);
    }
  });

  it('Round 46 regressions: PEDIT DECURVE smooth pruning, RECTANG/ARC/arithmetic Ctrl+Enter suppression, cross-piece perpendicular split-TRIM & 50k-entity perf, displaced FILLETRAD re-seating, and symmetric [line, arc] tangent pruning', () => {
    // 195. Round 46 (GPT P1-1): PEDIT DECURVE on bulge-1 polyline (-10,0)->(10,0) with `smooth` to slightly-off vertical line
    // (-10,0)->(-9.99999,20) prunes `smooth` instead of letting commit solve rotate the line by ~90°!
    {
      let d = createBlankDocument();
      const bpl: PolylineEntity = {
        ...base,
        id: 'sm_pl',
        type: 'polyline',
        vertices: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0 }],
        closed: false,
      };
      const ln = mkLine('sm_ln', -10, 0, -9.99999, 20);
      d.entities = [bpl, ln];
      d.constraints = [{ id: 'sm_c', category: 'geometric', kind: 'smooth', entityIds: ['sm_pl', 'sm_ln'], pointIndices: [0, 0] }];
      const st = startCommand('PEDIT', d, new Set(['sm_pl'])).nextState!;
      const res = handleCommandInput(st, 'D', d, null, 1);
      expect(res.docPatch).toBeDefined();
      const next = solveConstraintsSafe(res.docPatch!(d)).doc;
      expect((next.constraints ?? []).some((c) => c.id === 'sm_c')).toBe(false);
      const lnAfter = next.entities.find((e): e is LineEntity => e.id === 'sm_ln')!;
      expect(lnAfter.p2.x).toBeCloseTo(-9.99999, 4);
      expect(lnAfter.p2.y).toBeCloseTo(20, 4);
    }

    // 196. Round 46 (Claude P2 + Gemini P2-1 + GPT P1-2): Ctrl+Enter (`suppressConstraints: true`) adds ZERO constraints
    // on RECTANG DIM_H, ARC SER / SEA, CIRCLE CR, and arithmetic direct-distance `'2*5'`!
    {
      const mkInferDoc = () => {
        const d = createBlankDocument();
        d.settings.inferConstraints = true;
        d.settings.autoDimConstraints = true;
        return d;
      };
      // RECTANG Dimensions
      const rd = mkInferDoc();
      let rSt = startCommand('RECTANG', rd, new Set()).nextState!;
      rSt = handleCommandPoint(rSt, pt(0, 0), rd, 1).nextState!;
      rSt = handleCommandInput(rSt, 'D', rd, null, 1).nextState!;
      rSt = handleCommandInput(rSt, '80', rd, null, 1, undefined, { suppressConstraints: true }).nextState!;
      const rRes = handleCommandInput(rSt, '40', rd, null, 1, undefined, { suppressConstraints: true });
      expect(rRes.docPatch).toBeDefined();
      expect((rRes.docPatch!(rd).constraints ?? []).length).toBe(0);

      // ARC SER
      const ad = mkInferDoc();
      let aSt = startCommand('ARC', ad, new Set()).nextState!;
      aSt = handleCommandInput(aSt, 'SER', ad, null, 1).nextState!;
      aSt = handleCommandPoint(aSt, pt(0, 0), ad, 1).nextState!;
      aSt = handleCommandPoint(aSt, pt(10, 0), ad, 1).nextState!;
      const aRes = handleCommandInput(aSt, '8', ad, null, 1, undefined, { suppressConstraints: true });
      expect(aRes.docPatch).toBeDefined();
      expect((aRes.docPatch!(ad).constraints ?? []).length).toBe(0);

      // Arithmetic expression `2*5` with Ctrl+Enter
      const ld = mkInferDoc();
      let lSt = startCommand('LINE', ld, new Set()).nextState!;
      lSt = handleCommandPoint(lSt, pt(0, 0), ld, 1).nextState!;
      const lRes = handleCommandInput(lSt, '2*5', ld, pt(20, 0), 1, undefined, { suppressConstraints: true });
      expect(lRes.docPatch).toBeDefined();
      expect((lRes.docPatch!(ld).constraints ?? []).length).toBe(0);
    }

    // 197. Round 46 (GPT P2-1 + GPT P2-2 + Claude P3-2/3):
    // (a) Polyline split-TRIM transfers cross-piece `perpendicular [pl, pl] [0, 1]` onto `[piece0, piece1]`!
    {
      let d = createBlankDocument();
      const pl: PolylineEntity = { ...base, id: 'xp_pl', type: 'polyline', vertices: [pt(0, 0), pt(30, 0), pt(30, 30)], closed: false };
      const c1 = mkLine('xp_c1', 15, -5, 15, 5);
      const c2 = mkLine('xp_c2', 25, 15, 35, 15);
      d.entities = [pl, c1, c2];
      d.constraints = [{ id: 'xp_perp', category: 'geometric', kind: 'perpendicular', entityIds: ['xp_pl', 'xp_pl'], pointIndices: [0, 1] }];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const tr = handleCommandPoint(st, pt(25, 0), d, 1);
      expect(tr.docPatch).toBeDefined();
      const next = solveConstraintsSafe(tr.docPatch!(d)).doc;
      const p1 = next.entities.find((e): e is PolylineEntity => e.type === 'polyline' && e.id !== 'xp_pl')!;
      expect(p1).toBeDefined();
      const perp = (next.constraints ?? []).find((c) => c.id === 'xp_perp')!;
      expect(perp).toBeDefined();
      expect(perp.entityIds).toEqual(['xp_pl', p1.id]);
      expect(perp.pointIndices).toEqual([0, 0]);
    }
    // (b) Split-TRIM remapper with 4,000 horizontal edge constraints + 50,000 unrelated entities runs in O(E+C) (< 180ms)!
    {
      // `edges` horizontal edge constraints on an (edges + 1)-vertex polyline split in the middle, plus 12.5 unrelated
      // lines per edge (the test's own case: 4,000 edges and 50,000 lines).
      const mkSplit = (edges: number) => {
        const verts = Array.from({ length: edges + 1 }, (_, i) => pt(i * 10, 0));
        const bigPl: PolylineEntity = { ...base, id: 'sp50_pl', type: 'polyline', vertices: verts, closed: false };
        const half = edges / 2;
        const piece0: PolylineEntity = { ...bigPl, vertices: verts.slice(0, half) };
        const piece1: PolylineEntity = { ...bigPl, id: 'sp50_pl2', vertices: verts.slice(half + 1) };
        const noise: CadEntity[] = Array.from({ length: edges * 12.5 }, (_, i) => mkLine(`n_${i}`, i, 100, i + 1, 100));
        const cons: ParametricConstraint[] = Array.from({ length: edges }, (_, i) => ({
          id: `sp50_h_${i}`,
          category: 'geometric',
          kind: 'horizontal',
          entityIds: ['sp50_pl'],
          pointIndices: [i, i + 1],
        }));
        const doc = createBlankDocument();
        doc.entities = [piece0, piece1, ...noise];
        doc.constraints = cons;
        return { doc, bigPl, pieces: [piece0, piece1] };
      };
      // remapPolylineConstraintsAfterSplitTrim keeps no module-level cache, so repeat runs redo the whole remap.
      const remapSplit = ({ doc, bigPl, pieces }: ReturnType<typeof mkSplit>) => remapPolylineConstraintsAfterSplitTrim(doc, bigPl, pieces);
      expect((remapSplit(mkSplit(4000)).constraints ?? []).length).toBe(3998);
      // O(E + C): linear in entities and constraints together.
      expectGrowthUnder('Split-TRIM remap, n edge constraints + 12.5n unrelated lines', [1000, 4000], mkSplit, remapSplit);
    }

    // 198. Changed by filletrad-kopi-laas-01 (was Round 46 re-seating): when a fillet arc no longer meets its
    // remembered lines at that corner (displaced by +1,+1), FILLETRAD must refuse safely without modifying anything.
    {
      let d = createBlankDocument();
      d.entities = [mkLine('dr_l1', 0, 0, 100, 0), mkLine('dr_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', d, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', d, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', d, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), d, 1).nextState!;
      d = handleCommandPoint(fSt, pt(100, 80), d, 1).docPatch!(d);
      const arc = d.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      // Displace ONLY the arc by (+1, +1) so it no longer meets the corner lines
      const displacedDoc = {
        ...d,
        entities: d.entities.map((e) =>
          e.id === arc.id && e.type === 'arc' ? { ...e, center: pt(e.center.x + 1, e.center.y + 1) } : e,
        ),
      };
      const frStart = startCommand('FILLETRAD', displacedDoc, new Set([arc.id]));
      expect(frStart.nextState).toBeNull();
      expect(frStart.docPatch).toBeUndefined();
      expect(frStart.logs?.[0]).toMatch(/no longer meet this arc/);
    }

    // 199. Round 46 (Gemini P2-2): Reversed `[line, arc]` tangent order on unit semicircle + LENGTHEN DE -1.5709963268
    // prunes tangent symmetrically and succeeds (no priority-reversal false rejection)!
    {
      let d = createBlankDocument();
      const uArc: ArcEntity = { ...base, id: 'rev_a', type: 'arc', center: pt(0, 0), radius: 1, startAngle: 0, endAngle: Math.PI, clockwise: false };
      const uLn = mkLine('rev_l', -100, 1, 100, 1);
      d.entities = [uArc, uLn];
      d.constraints = [{ id: 'rev_tan', category: 'geometric', kind: 'tangent', entityIds: ['rev_l', 'rev_a'] }];
      let st = startCommand('LENGTHEN', d, new Set()).nextState!;
      st = handleCommandInput(st, 'DE', d, null, 1).nextState!;
      st = handleCommandInput(st, '-1.5709963268', d, null, 1).nextState!;
      const lg = handleCommandPoint(st, pt(-1, 0), d, 0.2);
      expect(lg.docPatch).toBeDefined();
      const next = solveConstraintsSafe(lg.docPatch!(d)).doc;
      expect((next.constraints ?? []).some((c) => c.id === 'rev_tan')).toBe(false);
    }
  });

  it('Round 47 regressions: PEDIT DECURVE detached-neighbor scope isolation, FROM/Close Ctrl+Enter suppression, ARC step-2 Ctrl+Enter===Ctrl+click parity, arithmetic expression directional preview parity, O(C log V) unindexed split-TRIM & FILLETRAD empty/no-op + PEDIT SPLINE smooth pruning', () => {
    // 200. Round 47 (GPT P1-1): PEDIT DECURVE pruning `smooth` does NOT seed detached untouched line `ln` into
    // commit `computeSolveScope`, so a pre-existing 89.9° angle on `ln` never moves `ln` during commit!
    {
      let d = createBlankDocument();
      const bpl: PolylineEntity = {
        ...base,
        id: 'dc_pl',
        type: 'polyline',
        vertices: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0 }],
        closed: false,
      };
      const ln = mkLine('dc_ln', -10, 0, -10, 20);
      d.entities = [bpl, ln];
      d.constraints = [
        { id: 'dc_h', category: 'geometric', kind: 'horizontal', entityIds: ['dc_pl'], pointIndices: [0, 1] },
        { id: 'dc_sm', category: 'geometric', kind: 'smooth', entityIds: ['dc_pl', 'dc_ln'], pointIndices: [0, 0] },
        { id: 'dc_ang', category: 'dimensional', kind: 'angle', entityIds: ['dc_ln'], targetValue: 89.9, expression: '89.9' },
      ];
      const st = startCommand('PEDIT', d, new Set(['dc_pl'])).nextState!;
      const res = handleCommandInput(st, 'D', d, null, 1);
      expect(res.docPatch).toBeDefined();
      const next = res.docPatch!(d);
      const scope = computeSolveScope(d, next);
      expect(scope.scopeEntityIds?.has('dc_ln')).toBeFalsy();
      const solved = solveConstraintsSafe(next, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
      const lnAfter = solved.doc.entities.find((e): e is LineEntity => e.id === 'dc_ln')!;
      expect(lnAfter.p2.x).toBeCloseTo(-10, 5);
      expect(lnAfter.p2.y).toBeCloseTo(20, 5);
    }

    // 201. Round 47 (GPT P1-2 + Gemini P3-2): Ctrl+Enter (`suppressConstraints: true`) suppresses constraints on
    // `FROM` offset `@8<0`, `LINE` Close (`'C'`), and `PLINE` Close (`'C'`)!
    {
      // FROM offset
      const fd = createBlankDocument();
      fd.settings.inferConstraints = true;
      let fSt = startCommand('LINE', fd, new Set()).nextState!;
      fSt = handleCommandPoint(fSt, pt(0, 0), fd, 1).nextState!;
      fSt = handleCommandInput(fSt, 'FROM', fd, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(2, 0), fd, 1).nextState!;
      const fRes = handleCommandInput(fSt, '@8<0', fd, null, 1, undefined, { suppressConstraints: true });
      expect(fRes.docPatch).toBeDefined();
      expect((fRes.docPatch!(fd).constraints ?? []).length).toBe(0);

      // LINE Close with Ctrl+Enter
      let ld = createBlankDocument();
      ld.settings.inferConstraints = true;
      let lSt = startCommand('LINE', ld, new Set()).nextState!;
      lSt = handleCommandPoint(lSt, pt(0, 0), ld, 1).nextState!;
      const lr1 = handleCommandPoint(lSt, pt(10, 0), ld, 1);
      ld = lr1.docPatch!(ld);
      const lr2 = handleCommandPoint(lr1.nextState!, pt(0, 10), ld, 1);
      ld = lr2.docPatch!(ld);
      const beforeCloseCount = (ld.constraints ?? []).length;
      const lClose = handleCommandInput(lr2.nextState!, 'C', ld, null, 1, undefined, { suppressConstraints: true });
      expect(lClose.docPatch).toBeDefined();
      expect((lClose.docPatch!(ld).constraints ?? []).length).toBe(beforeCloseCount);

      // PLINE Close with Ctrl+Enter suppresses vertical constraint on closing edge [2, 0]
      const pd = createBlankDocument();
      pd.settings.inferConstraints = true;
      let pSt = startCommand('PLINE', pd, new Set()).nextState!;
      pSt = handleCommandPoint(pSt, pt(0, 0), pd, 1).nextState!;
      pSt = handleCommandPoint(pSt, pt(10, 0), pd, 1).nextState!;
      pSt = handleCommandPoint(pSt, pt(0, 10), pd, 1).nextState!;
      const pClose = handleCommandInput(pSt, 'C', pd, null, 1, undefined, { suppressConstraints: true });
      expect(pClose.docPatch).toBeDefined();
      const pCons = pClose.docPatch!(pd).constraints ?? [];
      expect(pCons.some((c) => c.kind === 'vertical')).toBe(false);
    }

    // 202. Round 47 (Claude P2): ARC SCA & SER typed Ctrl+Enter keeps snapped start/end coincidence (matching Ctrl+click!)
    // while omitting radius Auto-Dim!
    {
      const baseDoc = createBlankDocument();
      baseDoc.settings.inferConstraints = true;
      baseDoc.settings.autoDimConstraints = true;
      const ln = mkLine('ac_l', -10, 0, 0, 0);
      baseDoc.entities = [ln];
      const startSnap = { kind: 'endpoint' as const, point: pt(0, 0), label: 'Endpoint', guides: [], entityId: 'ac_l', pointIndex: 1 };

      // SCA: snapped start -> center (0,10) -> typed angle 90 with Ctrl+Enter vs Ctrl+click
      let scaSt = startCommand('ARC', baseDoc, new Set()).nextState!;
      scaSt = handleCommandInput(scaSt, 'SCA', baseDoc, null, 1).nextState!;
      scaSt = handleCommandPoint(scaSt, pt(0, 0), baseDoc, 1, { endSnap: startSnap }).nextState!;
      scaSt = handleCommandPoint(scaSt, pt(0, 10), baseDoc, 1).nextState!;
      const scaTyped = handleCommandInput(scaSt, '90', baseDoc, null, 1, undefined, { suppressConstraints: true });
      const scaClick = handleCommandPoint(scaSt, pt(10, 10), baseDoc, 1, { suppressConstraints: true });
      const scaTypedCons = scaTyped.docPatch!(baseDoc).constraints ?? [];
      const scaClickCons = scaClick.docPatch!(baseDoc).constraints ?? [];
      expect(scaTypedCons.map((c) => c.kind)).toEqual(scaClickCons.map((c) => c.kind));
      expect(scaTypedCons.some((c) => c.kind === 'coincident' && c.entityIds.includes('ac_l'))).toBe(true);

      // SER: snapped start -> end (10,0) -> typed radius 8 with Ctrl+Enter keeps start coincidence & omits radius Auto-Dim
      let serSt = startCommand('ARC', baseDoc, new Set()).nextState!;
      serSt = handleCommandInput(serSt, 'SER', baseDoc, null, 1).nextState!;
      serSt = handleCommandPoint(serSt, pt(0, 0), baseDoc, 1, { endSnap: startSnap }).nextState!;
      serSt = handleCommandPoint(serSt, pt(10, 0), baseDoc, 1).nextState!;
      const serTyped = handleCommandInput(serSt, '8', baseDoc, null, 1, undefined, { suppressConstraints: true });
      const serCons = serTyped.docPatch!(baseDoc).constraints ?? [];
      expect(serCons.some((c) => c.kind === 'coincident' && c.entityIds.includes('ac_l'))).toBe(true);
      expect(serCons.some((c) => c.kind === 'radius')).toBe(false);
    }

    // 203. Round 47 (GPT P2-1): Arithmetic Dynamic Distance `'2*5'` with directional `parallel` preview matches `'10'`!
    {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.settings.autoDimConstraints = true;
      const ref30 = mkLine('ar_ref', 0, 0, Math.cos(Math.PI / 6) * 20, Math.sin(Math.PI / 6) * 20);
      d.entities = [ref30];
      let st = startCommand('LINE', d, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 10), d, 1).nextState!;
      const curPt = pt(Math.cos(Math.PI / 6) * 15, 10 + Math.sin(Math.PI / 6) * 15);
      const prev = inferLiveDrawingConstraints({
        commandName: 'LINE',
        commandStep: 1,
        commandPoints: [pt(0, 10)],
        basePoint: pt(0, 10),
        cursorWorld: curPt,
        snap: null,
        doc: d,
        zoom: 1,
        hoveredLine: ref30,
      });
      const dirPrevs = prev.inferred.filter((p) => p.kind !== 'coincident');
      const rNum = handleCommandInput(st, '10', d, prev.point, 1, undefined, { inferredPreviews: dirPrevs });
      const rExpr = handleCommandInput(st, '2*5', d, prev.point, 1, undefined, { inferredPreviews: dirPrevs });
      const numKinds = (rNum.docPatch!(d).constraints ?? []).map((c) => c.kind).sort();
      const exprKinds = (rExpr.docPatch!(d).constraints ?? []).map((c) => c.kind).sort();
      expect(exprKinds).toEqual(numKinds);
      expect(exprKinds).toContain('parallel');
      expect(exprKinds).toContain('distance');
    }

    // 204. Round 47 (GPT P2-2): Split-TRIM remapper on 4,001-vertex polyline + 4,000 UNINDEXED line-to-vertex coincidences
    // + 50,000 unrelated lines resolves each coincidence ONCE in O(log V) (was 640ms before the fix) and retains 3,999!
    {
      // `edges` unindexed coincidences against an (edges + 1)-vertex polyline split in the middle, plus 12.5
      // unrelated lines per edge (the test's own case: 4,000 coincidences and 50,000 lines).
      const mkUx = (edges: number) => {
        const verts = Array.from({ length: edges + 1 }, (_, i) => pt(i * 10, 0));
        const bigPl: PolylineEntity = { ...base, id: 'ux_pl', type: 'polyline', vertices: verts, closed: false };
        const half = edges / 2;
        const piece0: PolylineEntity = { ...bigPl, vertices: verts.slice(0, half) };
        const piece1: PolylineEntity = { ...bigPl, id: 'ux_pl2', vertices: verts.slice(half + 1) };
        const spokeLines: CadEntity[] = Array.from({ length: edges }, (_, i) => mkLine(`ux_l_${i}`, i * 10, 0, i * 10, 5));
        const noise: CadEntity[] = Array.from({ length: edges * 12.5 }, (_, i) => mkLine(`ux_n_${i}`, i, 100, i + 1, 100));
        const cons: ParametricConstraint[] = Array.from({ length: edges }, (_, i) => ({
          id: `ux_c_${i}`,
          category: 'geometric',
          kind: 'coincident',
          entityIds: ['ux_pl', `ux_l_${i}`],
        }));
        const doc = createBlankDocument();
        doc.entities = [piece0, piece1, ...spokeLines, ...noise];
        doc.constraints = cons;
        return { doc, bigPl, pieces: [piece0, piece1] };
      };
      // Each coincidence is resolved once in O(log V), so the remap grows near-linearly; a per-constraint vertex scan
      // would be quadratic.
      const remapUx = ({ doc, bigPl, pieces }: ReturnType<typeof mkUx>) => remapPolylineConstraintsAfterSplitTrim(doc, bigPl, pieces);
      expect((remapUx(mkUx(4000)).constraints ?? []).length).toBe(3999);
      expectGrowthUnder('#204 split-TRIM remap with n unindexed coincidences', [1000, 4000], mkUx, remapUx);

      // Round 48 (Claude P2-1 + GPT P2-1): Passing `resolvePairFast` (the exact resolver used by interactive TRIM!)
      // must ALSO engage the O(log V) lazy KD-tree on large polylines against non-polyline entities!
      const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);
      const remapUxFast = ({ doc, bigPl, pieces }: ReturnType<typeof mkUx>) =>
        remapPolylineConstraintsAfterSplitTrim(doc, bigPl, pieces, resolvePairFast);
      expect((remapUxFast(mkUx(4000)).constraints ?? []).length).toBe(3999);
      expectGrowthUnder('#204 split-TRIM remap with resolvePairFast', [1000, 4000], mkUx, remapUxFast);

      // Round 48 (Claude/Gemini P3): Unindexed polyline–spline coincidence (4-point spline ending on polyline)
      // remaps cleanly to spline endpoint index `1` (matching solver.ts) both with and without a resolver!
      const spPl: PolylineEntity = { ...base, id: 'sp_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(20, 0), pt(30, 0)], closed: false };
      const spP0: PolylineEntity = { ...spPl, vertices: [pt(0, 0), pt(10, 0)] };
      const spP1: PolylineEntity = { ...spPl, id: 'sp_pl2', vertices: [pt(20, 0), pt(30, 0)] };
      const spEnt: CadEntity = {
        ...base,
        id: 'sp_s',
        type: 'spline',
        points: [pt(30, 15), pt(32, 10), pt(28, 5), pt(30, 0)],
        closed: false,
      };
      const spDoc = createBlankDocument();
      spDoc.entities = [spP0, spP1, spEnt];
      spDoc.constraints = [{ id: 'sp_c', category: 'geometric', kind: 'coincident', entityIds: ['sp_pl', 'sp_s'] }];
      const spOutNoRes = remapPolylineConstraintsAfterSplitTrim(spDoc, spPl, [spP0, spP1]);
      const spOutWithRes = remapPolylineConstraintsAfterSplitTrim(spDoc, spPl, [spP0, spP1], resolvePairFast);
      expect((spOutNoRes.constraints ?? [])[0]).toMatchObject({ entityIds: ['sp_pl2', 'sp_s'], pointIndices: [1, 1] });
      expect((spOutWithRes.constraints ?? [])[0]).toMatchObject({ entityIds: ['sp_pl2', 'sp_s'], pointIndices: [1, 1] });
      expect(solveConstraintsSafe(spOutNoRes).maxError).toBeLessThan(1e-6);
    }

    // 205. Round 47 (Claude P3-1 + Gemini P3-1): Empty FILLETRAD input does NOT parse as 0 / delete fillet,
    // AND PEDIT SPLINE on a bulged open polyline prunes `smooth` at the bulged endpoint!
    {
      let fd = createBlankDocument();
      fd.entities = [mkLine('ef_l1', 0, 0, 100, 0), mkLine('ef_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', fd, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', fd, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', fd, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), fd, 1).nextState!;
      fd = handleCommandPoint(fSt, pt(100, 80), fd, 1).docPatch!(fd);
      const arc = fd.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      const frSt = startCommand('FILLETRAD', fd, new Set([arc.id])).nextState!;
      const emptyRes = handleCommandInput(frSt, '   ', fd, null, 1);
      expect(emptyRes.docPatch).toBeUndefined();

      let sd = createBlankDocument();
      const bpl: PolylineEntity = {
        ...base,
        id: 'spb_pl',
        type: 'polyline',
        vertices: [{ x: -10, y: 0, bulge: 1 }, { x: 10, y: 0 }, { x: 20, y: 10 }],
        closed: false,
      };
      const ln = mkLine('spb_ln', -10, 0, -10, 20);
      sd.entities = [bpl, ln];
      sd.constraints = [{ id: 'spb_sm', category: 'geometric', kind: 'smooth', entityIds: ['spb_pl', 'spb_ln'], pointIndices: [0, 0] }];
      const pSt = startCommand('PEDIT', sd, new Set(['spb_pl'])).nextState!;
      const spRes = handleCommandInput(pSt, 'S', sd, null, 1);
      expect(spRes.docPatch).toBeDefined();
      const spDoc = solveConstraintsSafe(spRes.docPatch!(sd)).doc;
      expect((spDoc.constraints ?? []).some((c) => c.id === 'spb_sm')).toBe(false);
    }
  });

  it('Round 48 regressions: split-TRIM preflight/commit priority & collapse parity, arithmetic polar Dynamic Input (`@2*5<90`, `@10<30+15`), and FILLETRAD Infinity rejection', () => {
    // 206. Round 48 (GPT P1): Split-TRIM preflight matches commit priority 1:1 (does NOT grant priority to the newly
    // created piece!) AND catches post-solve collapse so preflight never accepts an edit that commit would roll back!
    {
      const d = createBlankDocument();
      const target = mkLine('st_tgt', 0, 0, 100, 0);
      const cut1 = mkLine('st_c1', 30, -10, 30, 10);
      const cut2 = mkLine('st_c2', 70, -10, 70, 10);
      const ext = mkLine('st_ext', 70, 0, 70, 20);
      d.entities = [target, cut1, cut2, ext];
      // Legacy already-unsatisfied coincidence from external line start (70,0) to target far endpoint (100,0):
      d.constraints = [
        { id: 'st_co', category: 'geometric', kind: 'coincident', entityIds: ['st_ext', 'st_tgt'], pointIndices: [0, 1] },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const res = handleCommandPoint(st, pt(50, 0), d, 1);
      expect(res.docPatch).toBeUndefined();
    }

    // 207. Round 48 (Claude P2-2 + GPT P2-2): Arithmetic Dynamic Input distance with explicit angle (`@2*5<90`, `@2*5<30`)
    // AND arithmetic angle (`@10<30+15`, blank distance + `@15<30+15`) honor exact typed polar values without stale directional
    // previews, and Ctrl+Enter (`suppressConstraints: true`) creates 0 constraints!
    {
      const d = createBlankDocument();
      d.settings.inferConstraints = true;
      d.settings.autoDimConstraints = true;
      let st = startCommand('LINE', d, new Set()).nextState!;
      st = handleCommandPoint(st, pt(0, 0), d, 1).nextState!;

      // `@2*5<90` -> vertical line (0,0)->(0,10) with distance=10 & vertical
      const r90 = handleCommandInput(st, '@2*5<90', d, pt(10, 0), 1);
      expect(r90.docPatch).toBeDefined();
      const d90 = r90.docPatch!(d);
      const l90 = d90.entities[0] as LineEntity;
      expect(l90.p2.x).toBeCloseTo(0, 5);
      expect(l90.p2.y).toBeCloseTo(10, 5);
      expect((d90.constraints ?? []).some((c) => c.kind === 'distance' && Math.abs((c.targetValue ?? 0) - 10) < 1e-4)).toBe(true);
      expect((d90.constraints ?? []).some((c) => c.kind === 'vertical')).toBe(true);

      // `@2*5<30` -> 30° line of length 10, NO spurious horizontal/vertical
      const r30 = handleCommandInput(st, '@2*5<30', d, pt(10, 0), 1);
      expect(r30.docPatch).toBeDefined();
      const d30 = r30.docPatch!(d);
      const l30 = d30.entities[0] as LineEntity;
      expect(l30.p2.x).toBeCloseTo(10 * Math.cos(Math.PI / 6), 5);
      expect(l30.p2.y).toBeCloseTo(10 * Math.sin(Math.PI / 6), 5);
      expect((d30.constraints ?? []).some((c) => c.kind === 'horizontal' || c.kind === 'vertical')).toBe(false);

      // `@10<30+15` -> 45° line of length 10; blank distance (`skipAutoDimLength: true`) omits length Auto-Dim
      const rAngExpr = handleCommandInput(st, '@15<30+15', d, pt(15, 0), 1, undefined, { skipAutoDimLength: true });
      expect(rAngExpr.docPatch).toBeDefined();
      const dAngExpr = rAngExpr.docPatch!(d);
      const lAng = dAngExpr.entities[0] as LineEntity;
      expect(lAng.p2.x).toBeCloseTo(15 * Math.SQRT1_2, 5);
      expect(lAng.p2.y).toBeCloseTo(15 * Math.SQRT1_2, 5);
      expect((dAngExpr.constraints ?? []).some((c) => c.kind === 'distance')).toBe(false);
      expect((dAngExpr.constraints ?? []).some((c) => c.kind === 'angle' && Math.abs((c.targetValue ?? 0) - 45) < 1e-4)).toBe(true);

      // Ctrl+Enter (`suppressConstraints: true`) on `@2*5<90` adds 0 constraints
      const rSup = handleCommandInput(st, '@2*5<90', d, pt(10, 0), 1, undefined, { suppressConstraints: true });
      expect(rSup.docPatch).toBeDefined();
      expect((rSup.docPatch!(d).constraints ?? []).length).toBe(0);
    }

    // 208. Round 48 (Gemini P3-2): `FILLETRAD` rejects `'Infinity'` / `'-Infinity'` and keeps the user in step 1!
    {
      let fd = createBlankDocument();
      fd.entities = [mkLine('inf_l1', 0, 0, 100, 0), mkLine('inf_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', fd, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', fd, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', fd, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), fd, 1).nextState!;
      fd = handleCommandPoint(fSt, pt(100, 80), fd, 1).docPatch!(fd);
      const arc = fd.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      const frSt = startCommand('FILLETRAD', fd, new Set([arc.id])).nextState!;
      const infRes = handleCommandInput(frSt, 'Infinity', fd, null, 1);
      expect(infRes.docPatch).toBeUndefined();
      expect(infRes.nextState?.name).toBe('FILLETRAD');
      expect(infRes.nextState?.step).toBe(1);
    }
  });

  it('Round 49 regressions: Math.hypot KD-tree solver parity & circle-smooth/small-polyline consistency, split-TRIM rollback near-collapse parity, FILLET/CHAMFER Ctrl suppression & FILLETRAD expressions', () => {
    const resolvePairFast = (a: CadEntity, b: CadEntity, inc: boolean): [number, number] =>
      resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc);

    // 209. Round 49 (GPT P2-1 + Claude P3-2 + Gemini P3-1):
    // 36-vertex polyline where vertex 0 and vertex 35 have IDENTICAL Math.hypot distance to the probe point
    // even though dx*dx + dy*dy differs by 1 ULP -> KD-tree MUST match solver.ts and pick vertex 0!
    {
      const probe = pt(0, 0);
      // At (1, 1.4e-8): Math.hypot(1, 1.4e-8) === Math.hypot(1, 0) === 1 in IEEE-754 double,
      // while 1*1 + (1.4e-8)^2 = 1.0000000000000002 > 1*1 + 0^2 = 1!
      expect(Math.hypot(1, 1.4e-8)).toBe(Math.hypot(1, 0));
      expect(1 * 1 + 1.4e-8 * 1.4e-8).toBeGreaterThan(1);
      const verts = [pt(1, 1.4e-8)];
      for (let i = 1; i < 35; i++) verts.push(pt(10 + i, 5));
      verts.push(pt(1, 0));
      const pl36: PolylineEntity = { ...base, id: 'mh_pl', type: 'polyline', vertices: verts, closed: false };
      const p0: PolylineEntity = { ...pl36, vertices: verts.slice(0, 10) };
      const p1: PolylineEntity = { ...pl36, id: 'mh_pl2', vertices: verts.slice(25) };
      const ln = mkLine('mh_ln', probe.x, probe.y, -10, 0);
      const doc = createBlankDocument();
      doc.entities = [p0, p1, ln];
      doc.constraints = [{ id: 'mh_c', category: 'geometric', kind: 'coincident', entityIds: ['mh_pl', 'mh_ln'] }];
      const expectedSolver = resolvePairFast(pl36, ln, true);
      expect(expectedSolver).toEqual([0, 0]);
      const remapped = remapPolylineConstraintsAfterSplitTrim(doc, pl36, [p0, p1], resolvePairFast);
      expect((remapped.constraints ?? [])[0]).toMatchObject({ entityIds: ['mh_pl', 'mh_ln'], pointIndices: [0, 0] });

      // Degenerate unindexed `smooth` between circle and polyline drops identically for <32 AND >=32 vertices
      const circ: CircleEntity = { ...base, id: 'cs_c', type: 'circle', center: pt(1, 0), radius: 5 };
      const smallPl: PolylineEntity = { ...base, id: 'cs_s', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(20, 0), pt(30, 0)], closed: false };
      const sp0: PolylineEntity = { ...smallPl, vertices: [pt(0, 0), pt(10, 0)] };
      const sp1: PolylineEntity = { ...smallPl, id: 'cs_s2', vertices: [pt(20, 0), pt(30, 0)] };
      const dSmall = createBlankDocument();
      dSmall.entities = [sp0, sp1, circ];
      dSmall.constraints = [{ id: 'sm_s', category: 'geometric', kind: 'smooth', entityIds: ['cs_s', 'cs_c'] }];
      expect((remapPolylineConstraintsAfterSplitTrim(dSmall, smallPl, [sp0, sp1], resolvePairFast).constraints ?? []).length).toBe(0);

      const dBig = createBlankDocument();
      dBig.entities = [p0, p1, circ];
      dBig.constraints = [{ id: 'sm_b', category: 'geometric', kind: 'smooth', entityIds: ['mh_pl', 'cs_c'] }];
      expect((remapPolylineConstraintsAfterSplitTrim(dBig, pl36, [p0, p1], resolvePairFast).constraints ?? []).length).toBe(0);

      // Large polyline vs small 4-vertex polyline also remaps cleanly via KD-tree
      const rectPl: PolylineEntity = { ...base, id: 'sm_rect', type: 'polyline', vertices: [pt(1, 0), pt(2, 0), pt(2, 1), pt(1, 1)], closed: true };
      const dRect = createBlankDocument();
      dRect.entities = [p0, p1, rectPl];
      dRect.constraints = [{ id: 'rc_c', category: 'geometric', kind: 'coincident', entityIds: ['mh_pl', 'sm_rect'] }];
      const outRect = remapPolylineConstraintsAfterSplitTrim(dRect, pl36, [p0, p1], resolvePairFast);
      expect((outRect.constraints ?? [])[0]).toMatchObject({ entityIds: ['mh_pl', 'sm_rect'], pointIndices: [0, 0] });
    }

    // 210. Round 49 (GPT P2-2 + Gemini P3-2): Split-TRIM leaving a ~0.00005 near-collapsed piece on a line with
    // pre-existing contradictory H+V constraints (both before and after roll back) MUST reject at preflight,
    // matching `App.tsx` `hasCollapsedConstrainedEntity(..., false)`!
    {
      const d = createBlankDocument();
      const target = mkLine('nc_tgt', 0, 0, 0.2, 0.2);
      const cut1 = mkLine('nc_c1', 0.000035, -0.1, 0.000035, 0.1);
      const cut2 = mkLine('nc_c2', 0.1, -0.1, 0.1, 0.3);
      d.entities = [target, cut1, cut2];
      // Contradictory H + V on a diagonal line guarantees BOTH before-solve and after-solve roll back!
      d.constraints = [
        { id: 'nc_h', category: 'geometric', kind: 'horizontal', entityIds: ['nc_tgt'] },
        { id: 'nc_v', category: 'geometric', kind: 'vertical', entityIds: ['nc_tgt'] },
      ];
      const st = startCommand('TRIM', d, new Set()).nextState!;
      const res = handleCommandPoint(st, pt(0.05, 0.05), d, 0.05);
      expect(res.docPatch).toBeUndefined();
    }

    // 211. Round 49 (GPT P3): Ctrl+click (`suppressConstraints: true`) on second pick of FILLET and CHAMFER
    // suppresses corner transition inference (0 new coincident/tangent constraints added)!
    {
      const buildBase = () => {
        const d = createBlankDocument();
        d.settings.inferConstraints = true;
        d.entities = [mkLine('fc_l1', 0, 0, 100, 0), mkLine('fc_l2', 100, 0, 100, 100)];
        return d;
      };
      // FILLET with suppressConstraints: true
      const fd = buildBase();
      let fSt = startCommand('FILLET', fd, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', fd, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', fd, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), fd, 1).nextState!;
      const fRes = handleCommandPoint(fSt, pt(100, 80), fd, 1, { suppressConstraints: true });
      expect(fRes.docPatch).toBeDefined();
      expect((fRes.docPatch!(fd).constraints ?? []).length).toBe(0);

      // CHAMFER with suppressConstraints: true
      const cd = buildBase();
      let cSt = startCommand('CHAMFER', cd, new Set()).nextState!;
      cSt = handleCommandInput(cSt, 'D', cd, null, 1).nextState!;
      cSt = handleCommandInput(cSt, '10', cd, null, 1).nextState!;
      cSt = handleCommandInput(cSt, '10', cd, null, 1).nextState!;
      cSt = handleCommandPoint(cSt, pt(20, 0), cd, 1).nextState!;
      const cRes = handleCommandPoint(cSt, pt(100, 80), cd, 1, { suppressConstraints: true });
      expect(cRes.docPatch).toBeDefined();
      expect((cRes.docPatch!(cd).constraints ?? []).length).toBe(0);
    }

    // 212. Round 49 (Claude P3-4): FILLETRAD evaluates arithmetic expressions like `'5/2'` -> radius `2.5`!
    {
      let fd = createBlankDocument();
      fd.entities = [mkLine('fe_l1', 0, 0, 100, 0), mkLine('fe_l2', 100, 0, 100, 100)];
      let fSt = startCommand('FILLET', fd, new Set()).nextState!;
      fSt = handleCommandInput(fSt, 'R', fd, null, 1).nextState!;
      fSt = handleCommandInput(fSt, '10', fd, null, 1).nextState!;
      fSt = handleCommandPoint(fSt, pt(20, 0), fd, 1).nextState!;
      fd = handleCommandPoint(fSt, pt(100, 80), fd, 1).docPatch!(fd);
      const arc = fd.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      const frSt = startCommand('FILLETRAD', fd, new Set([arc.id])).nextState!;
      const exprRes = handleCommandInput(frSt, '5/2', fd, null, 1);
      expect(exprRes.docPatch).toBeDefined();
      const updatedArc = exprRes.docPatch!(fd).entities.find((e): e is ArcEntity => e.id === arc.id)!;
      expect(updatedArc.radius).toBeCloseTo(2.5, 5);
    }

    // 213. Round 50 (GPT P2 + Claude P3-1): KD-tree box bound floating-point margin prevents V8/Node 1-ULP
    // non-monotonic `Math.hypot` rounding (`1.8097753589972854` vs `1.8097753589972856` at `y = 1.1310058585368097`)
    // from pruning a subtree containing a closer vertex — verified in BOTH slot orders, plus consistent zero-point
    // partner (`ellipse`) drop across <32 and >=32 vertices!
    {
      const xSmaller = 1.8097753589972854;
      const xLarger = 1.8097753589972856;
      const yVal = 1.1310058585368097;
      // Put 18 vertices in x >= xSmaller (indices 0..17, including (xSmaller, 20) & (xLarger, yVal)) and
      // 18 vertices in x <= -xLarger (indices 18..35, ending at (-xLarger, yVal)) so the KD-tree root splits
      // them into SEPARATE subtrees — failing without the Round 50 `boxDist` margin!
      const verts36 = [
        pt(xSmaller, 20),
        pt(xLarger, yVal),
        ...Array.from({ length: 16 }, (_, k) => pt(10 + k, 10 + (k % 4))),
        ...Array.from({ length: 17 }, (_, k) => pt(-10 - k, -10 - (k % 4))),
        pt(-xLarger, yVal),
      ];
      const pl36: PolylineEntity = { ...base, id: 'nm_pl', type: 'polyline', vertices: verts36, closed: false };
      const p0: PolylineEntity = { ...pl36, vertices: verts36.slice(0, 12) };
      const p1: PolylineEntity = { ...pl36, id: 'nm_pl2', vertices: verts36.slice(24) };
      const ln = mkLine('nm_ln', 0, 0, 0, -5);
      const expectedSlot0 = resolvePairFast(pl36, ln, true);
      const expectedSlot1 = resolvePairFast(ln, pl36, true);
      expect(expectedSlot0).toEqual([1, 0]);
      expect(expectedSlot1).toEqual([0, 1]);

      const d0 = createBlankDocument();
      d0.entities = [p0, p1, ln];
      d0.constraints = [{ id: 'nm_c0', category: 'geometric', kind: 'coincident', entityIds: ['nm_pl', 'nm_ln'] }];
      const out0 = remapPolylineConstraintsAfterSplitTrim(d0, pl36, [p0, p1], resolvePairFast);
      expect((out0.constraints ?? [])[0]).toMatchObject({ entityIds: ['nm_pl', 'nm_ln'], pointIndices: expectedSlot0 });

      const d1 = createBlankDocument();
      d1.entities = [p0, p1, ln];
      d1.constraints = [{ id: 'nm_c1', category: 'geometric', kind: 'coincident', entityIds: ['nm_ln', 'nm_pl'] }];
      const out1 = remapPolylineConstraintsAfterSplitTrim(d1, pl36, [p0, p1], resolvePairFast);
      expect((out1.constraints ?? [])[0]).toMatchObject({ entityIds: ['nm_ln', 'nm_pl'], pointIndices: expectedSlot1 });

      // Zero-point partner (`ellipse`) drops consistently for BOTH <32 and >=32 vertices!
      const ell: CadEntity = { ...base, id: 'zp_e', type: 'ellipse', center: pt(0, 0), rx: 5, ry: 3, rotation: 0 };
      const plSmall: PolylineEntity = { ...base, id: 'zp_s', type: 'polyline', vertices: [pt(0, 0), pt(5, 0), pt(10, 0)], closed: false };
      const dEllSmall = createBlankDocument();
      dEllSmall.entities = [
        { ...plSmall, vertices: [pt(0, 0), pt(5, 0)] },
        { ...plSmall, id: 'zp_s2', vertices: [pt(5, 0), pt(10, 0)] },
        ell,
      ];
      dEllSmall.constraints = [{ id: 'zp_c1', category: 'geometric', kind: 'coincident', entityIds: ['zp_s', 'zp_e'] }];
      expect(
        (remapPolylineConstraintsAfterSplitTrim(dEllSmall, plSmall, [dEllSmall.entities[0] as PolylineEntity, dEllSmall.entities[1] as PolylineEntity], resolvePairFast).constraints ?? []).length,
      ).toBe(0);
      const dEllBig = createBlankDocument();
      dEllBig.entities = [p0, p1, ell];
      dEllBig.constraints = [{ id: 'zp_c2', category: 'geometric', kind: 'coincident', entityIds: ['nm_pl', 'zp_e'] }];
      expect((remapPolylineConstraintsAfterSplitTrim(dEllBig, pl36, [p0, p1], resolvePairFast).constraints ?? []).length).toBe(0);

      // 214. Round 51 (GPT P2 + P3): 1-point spline + polyline split-TRIM preserves valid `coincident` in BOTH
      // slot orders (matching `solver.ts:35`), AND `PEDIT Open` / `PEDIT Spline` both drop degenerate
      // `circle`+`smooth` and `ellipse`+`coincident` identically!
      const sp1: CadEntity = { ...base, id: 'sp1_ent', type: 'spline', points: [pt(xLarger, yVal)], closed: false };
      const dSp0 = createBlankDocument();
      dSp0.entities = [p0, p1, sp1];
      dSp0.constraints = [{ id: 'sp1_c0', category: 'geometric', kind: 'coincident', entityIds: ['nm_pl', 'sp1_ent'] }];
      expect((remapPolylineConstraintsAfterSplitTrim(dSp0, pl36, [p0, p1], resolvePairFast).constraints ?? [])[0]).toMatchObject({
        entityIds: ['nm_pl', 'sp1_ent'],
        pointIndices: [1, 0],
      });
      const dSp1 = createBlankDocument();
      dSp1.entities = [p0, p1, sp1];
      dSp1.constraints = [{ id: 'sp1_c1', category: 'geometric', kind: 'coincident', entityIds: ['sp1_ent', 'nm_pl'] }];
      expect((remapPolylineConstraintsAfterSplitTrim(dSp1, pl36, [p0, p1], resolvePairFast).constraints ?? [])[0]).toMatchObject({
        entityIds: ['sp1_ent', 'nm_pl'],
        pointIndices: [0, 1],
      });

      const closedPl: PolylineEntity = { ...base, id: 'po_pl', type: 'polyline', vertices: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true };
      const circDeg: CircleEntity = { ...base, id: 'po_c', type: 'circle', center: pt(0, 0), radius: 5 };
      const dPedOpen = createBlankDocument();
      dPedOpen.entities = [closedPl, circDeg, ell];
      dPedOpen.constraints = [
        { id: 'po_sm', category: 'geometric', kind: 'smooth', entityIds: ['po_pl', 'po_c'] },
        { id: 'po_el', category: 'geometric', kind: 'coincident', entityIds: ['po_pl', 'zp_e'] },
      ];
      const openSt = startCommand('PEDIT', dPedOpen, new Set(['po_pl'])).nextState!;
      const openRes = handleCommandInput(openSt, 'O', dPedOpen, null, 1);
      expect(openRes.docPatch).toBeDefined();
      expect((openRes.docPatch!(dPedOpen).constraints ?? []).length).toBe(0);
      const splSt = startCommand('PEDIT', dPedOpen, new Set(['po_pl'])).nextState!;
      const splRes = handleCommandInput(splSt, 'S', dPedOpen, null, 1);
      expect(splRes.docPatch).toBeDefined();
      expect((splRes.docPatch!(dPedOpen).constraints ?? []).length).toBe(0);
    }
  });
});
