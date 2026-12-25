import { describe, expect, it } from 'vitest';
import {
  arcEndpoints,
  closestPointOnArc,
  closestPointOnSegment,
  dist,
  type Point2D,
} from '@geom/index';
import {
  applyEntityGripMove,
  breakEntityAtPoints,
  createBlankDocument,
  extendEntityAtPoint,
  getEntityMetrics,
  lengthenEntity,
  makeBaseProps,
  trimEntityAtPoint,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type HatchEntity,
  type LineEntity,
  type SnapResult,
} from '@core/index';
import {
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandPointMeta,
} from '../../engine/commandRunner';
import {
  repairDimensionVertexRefs,
  syncAssociativeDimensions,
  syncAssociativeHatches,
} from '../parametric/associative';

function commit(prev: CadDocument, next: CadDocument): CadDocument {
  const repaired = repairDimensionVertexRefs(prev, next);
  return syncAssociativeHatches(syncAssociativeDimensions(repaired), prev);
}

function makeQuarterCircleDoc(): {
  doc: CadDocument;
  arcId: string;
  bottomId: string;
  leftId: string;
} {
  const doc = createBlankDocument('quarter', 'mm');
  const base = makeBaseProps(doc);
  // Arc placed BEFORE the lines so center (0,0) and start (40,0) appear first in doc.entities!
  const arc: ArcEntity = {
    ...base,
    id: 'a-ccw',
    type: 'arc',
    center: { x: 0, y: 0 },
    radius: 40,
    startAngle: 0,
    endAngle: Math.PI / 2,
    clockwise: false,
  };
  const bottom: LineEntity = {
    ...base,
    id: 'l-bottom',
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: 40, y: 0 },
  };
  const left: LineEntity = {
    ...base,
    id: 'l-left',
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: 0, y: 40 },
  };
  doc.entities = [arc, bottom, left];
  return { doc, arcId: arc.id, bottomId: bottom.id, leftId: left.id };
}

function addDimLinear(
  doc: CadDocument,
  p1: Point2D,
  p2: Point2D,
  textPos: Point2D,
  snaps?: [SnapResult | null, SnapResult | null],
): { doc: CadDocument; dim: DimensionEntity } {
  let state: ActiveCommandState | null = startCommand('DIMLINEAR', doc, new Set()).nextState!;
  const meta0: CommandPointMeta | undefined = snaps
    ? { endSnap: snaps[0], ...(snaps[0] === null ? { typedPoint: true } : {}) }
    : { typedPoint: true };
  const meta1: CommandPointMeta | undefined = snaps
    ? { endSnap: snaps[1], ...(snaps[1] === null ? { typedPoint: true } : {}) }
    : { typedPoint: true };
  state = handleCommandPoint(state!, p1, doc, 1, meta0).nextState!;
  state = handleCommandPoint(state!, p2, doc, 1, meta1).nextState!;
  const res = handleCommandPoint(state!, textPos, doc, 1);
  const next = commit(doc, res.docPatch!(doc));
  const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
  return { doc: next, dim };
}

function addHatch(doc: CadDocument, seed: Point2D): { doc: CadDocument; hatch: HatchEntity } {
  const st = startCommand('HATCH', doc, new Set()).nextState!;
  const res = handleCommandPoint(st, seed, doc, 1);
  expect(res.docPatch).toBeDefined();
  const next = commit(doc, res.docPatch!(doc));
  const hatch = next.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
  return { doc: next, hatch };
}

function runStretch(doc: CadDocument, c1: Point2D, c2: Point2D, basePt: Point2D, toPt: Point2D): CadDocument {
  let st: ActiveCommandState | null = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st!, c1, doc, 1).nextState!;
  st = handleCommandPoint(st!, c2, doc, 1).nextState!;
  st = handleCommandPoint(st!, basePt, doc, 1).nextState!;
  const res = handleCommandPoint(st!, toPt, doc, 1);
  expect(res.docPatch).toBeDefined();
  return commit(doc, res.docPatch!(doc));
}

function maxDistanceToBoundary(loop: readonly Point2D[], entities: readonly CadEntity[]): number {
  let worst = 0;
  for (const pt of loop) {
    let best = Infinity;
    for (const e of entities) {
      if (e.type === 'line') {
        best = Math.min(best, closestPointOnSegment(pt, e.p1, e.p2).dist);
      } else if (e.type === 'arc') {
        best = Math.min(best, closestPointOnArc(pt, e).dist);
      }
    }
    if (best > worst) worst = best;
  }
  return worst;
}

describe('STRETCH on arc endpoint with coincident line/center DIMLINEAR and composite HATCH', () => {
  it('keeps DIMLINEAR at 60.00 on the bottom line and updates composite HATCH smoothly without a tear', () => {
    const { doc: baseDoc, arcId, bottomId, leftId } = makeQuarterCircleDoc();
    const { doc: withDim } = addDimLinear(baseDoc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    const { doc: withHatch } = addHatch(withDim, { x: 15, y: 15 });

    const after = runStretch(withHatch, { x: 35, y: -5 }, { x: 45, y: 5 }, { x: 0, y: 0 }, { x: 20, y: 0 });
    const bottom = after.entities.find((e): e is LineEntity => e.id === bottomId)!;
    const left = after.entities.find((e): e is LineEntity => e.id === leftId)!;
    const arc = after.entities.find((e): e is ArcEntity => e.id === arcId)!;
    const dim = after.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    const hatch = after.entities.find((e): e is HatchEntity => e.type === 'hatch')!;

    expect(bottom.p1).toEqual({ x: 0, y: 0 });
    expect(bottom.p2).toEqual({ x: 60, y: 0 });
    // Dimension must stay on bottom line (0,0)-(60,0) and measure 60.00, not 57.53!
    expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(dist(dim.p2, { x: 60, y: 0 })).toBeLessThan(1e-4);
    expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(60, 4);

    // Hatch boundary must follow the stretched arc + bottom + left smoothly with zero tear.
    expect(hatch.loops).toHaveLength(1);
    const maxErr = maxDistanceToBoundary(hatch.loops[0], [bottom, left, arc]);
    expect(maxErr).toBeLessThan(0.1);
    const maxX = Math.max(...hatch.loops[0].map((p) => p.x));
    expect(maxX).toBeCloseTo(60, 2);
    // Exact quarter-stretched area: triangle (0,0)-(60,0)-(0,40) = 1200 plus circular segment of stretched arc
    const arcArea = getEntityMetrics(hatch, after).area!;
    expect(arcArea).toBeGreaterThan(1700);
  });

  it('binds DIMLINEAR to what the user explicitly snapped to (center vs endpoint), otherwise prefers endpoint', () => {
    const { doc, arcId, bottomId } = makeQuarterCircleDoc();

    // Explicit Center OSNAP on arc -> binds to arc center.
    const centerSnap: SnapResult = {
      point: { x: 0, y: 0 },
      kind: 'center',
      label: 'Center',
      guides: [],
      entityId: arcId,
      pointIndex: 2,
    };
    const endSnap: SnapResult = {
      point: { x: 40, y: 0 },
      kind: 'endpoint',
      label: 'Endpoint',
      guides: [],
      entityId: bottomId,
      pointIndex: 1,
    };
    const { dim: dimCenter } = addDimLinear(doc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 }, [
      centerSnap,
      endSnap,
    ]);
    expect(dimCenter.assocRef1).toEqual({ entityId: arcId, pointRole: 'center' });
    expect(dimCenter.assocRef2).toEqual({ entityId: bottomId, pointRole: 'p2' });

    // Explicit Endpoint OSNAP on bottom line -> binds to line p1.
    const lineEndSnap: SnapResult = {
      point: { x: 0, y: 0 },
      kind: 'endpoint',
      label: 'Endpoint',
      guides: [],
      entityId: bottomId,
      pointIndex: 0,
    };
    const { dim: dimLine } = addDimLinear(doc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 }, [
      lineEndSnap,
      endSnap,
    ]);
    expect(dimLine.assocRef1).toEqual({ entityId: bottomId, pointRole: 'p1' });
    expect(dimLine.assocRef2).toEqual({ entityId: bottomId, pointRole: 'p2' });

    // No explicit snap (typed coordinates) -> prefers line endpoint over arc center!
    const { dim: dimTyped } = addDimLinear(doc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    expect(dimTyped.assocRef1).toEqual({ entityId: bottomId, pointRole: 'p1' });
    expect(dimTyped.assocRef2).toEqual({ entityId: bottomId, pointRole: 'p2' });
  });

  it('repairs legacy saved beta.38 drawings where DIMLINEAR had assocRef1 on arc center and HATCH had no associativeIds', () => {
    const { doc: baseDoc, arcId, bottomId, leftId } = makeQuarterCircleDoc();
    const { doc: withHatch } = addHatch(baseDoc, { x: 15, y: 15 });
    // Simulate a legacy saved beta.38 file where DIMLINEAR bound p1 to arc center and p2 to arc start.
    const legacyDim: DimensionEntity = {
      ...makeBaseProps(withHatch),
      id: 'd-legacy',
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 40, y: 0 },
      textPos: { x: 20, y: -15 },
      assocRef1: { entityId: arcId, pointRole: 'center' },
      assocRef2: { entityId: arcId, pointRole: 'start' },
    };
    const legacyDoc: CadDocument = { ...withHatch, entities: [...withHatch.entities, legacyDim] };

    const after = runStretch(legacyDoc, { x: 35, y: -5 }, { x: 45, y: 5 }, { x: 0, y: 0 }, { x: 20, y: 0 });
    const dim = after.entities.find((e): e is DimensionEntity => e.id === 'd-legacy')!;
    const hatch = after.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    const bottom = after.entities.find((e): e is LineEntity => e.id === bottomId)!;
    const left = after.entities.find((e): e is LineEntity => e.id === leftId)!;
    const arc = after.entities.find((e): e is ArcEntity => e.id === arcId)!;

    expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(dist(dim.p2, { x: 60, y: 0 })).toBeLessThan(1e-4);
    expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(60, 4);
    expect(maxDistanceToBoundary(hatch.loops[0], [bottom, left, arc])).toBeLessThan(0.1);
  });

  it('keeps DIMLINEAR on the bottom line intact during TRIM, EXTEND, BREAK, LENGTHEN and arc grips, and keeps HATCH valid', () => {
    const { doc: baseDoc, arcId, bottomId, leftId } = makeQuarterCircleDoc();
    const { doc: withDim } = addDimLinear(baseDoc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    const { doc: ready } = addHatch(withDim, { x: 15, y: 15 });

    // 1. LENGTHEN arc end by -5 mm -> bottom line dim stays 40.00
    {
      const arc = ready.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const lengthened = lengthenEntity(arc, 'delta', -5, { x: 39.8, y: 3 })!;
      expect(lengthened).not.toBeNull();
      const next = commit(ready, { ...ready, entities: ready.entities.map((e) => (e.id === arcId ? lengthened : e)) });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
    }

    // 2. TRIM arc against a diagonal cutter -> bottom line dim stays 40.00
    {
      const cutter: LineEntity = { ...makeBaseProps(ready), id: 'cut', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 50 } };
      const withCutter: CadDocument = { ...ready, entities: [...ready.entities, cutter] };
      const arc = withCutter.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const trimmed = trimEntityAtPoint(withCutter, arc, { x: 39.5, y: 5 })!;
      expect(trimmed).not.toBeNull();
      const removeSet = new Set(trimmed.removeIds);
      const next = commit(withCutter, {
        ...withCutter,
        entities: [...withCutter.entities.filter((e) => !removeSet.has(e.id)), ...trimmed.addEntities],
      });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
    }

    // 3. EXTEND arc beyond bottom line -> bottom line dim stays 40.00
    {
      const bound: LineEntity = { ...makeBaseProps(ready), id: 'bnd', type: 'line', p1: { x: 0, y: -40 }, p2: { x: 50, y: -40 } };
      const withBound: CadDocument = { ...ready, entities: [...ready.entities, bound] };
      const arc = withBound.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const extended = extendEntityAtPoint(withBound, arc, { x: 39.5, y: 5 });
      if (extended) {
        const next = commit(withBound, {
          ...withBound,
          entities: withBound.entities.map((e) => (e.id === arcId ? extended : e)),
        });
        const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
        expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
        expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
      }
    }

    // 4. BREAK arc -> bottom line dim stays 40.00 and hatch stays intact (does not vanish)
    {
      const arc = ready.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const pieces = breakEntityAtPoints(arc, { x: 38, y: 12 }, { x: 28, y: 28 })!;
      expect(pieces).not.toBeNull();
      const next = commit(ready, { ...ready, entities: [...ready.entities.filter((e) => e.id !== arcId), ...pieces] });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      const hatch = next.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
      expect(hatch.loops[0].length).toBeGreaterThan(10);
    }

    // 5. Arc grip move (mid grip -> R=50 while extending bottom & left lines to 50) -> hatch follows new R=50 boundary
    {
      const arc = ready.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const movedArc = applyEntityGripMove(arc, 'mid', { x: 50 * Math.SQRT1_2, y: 50 * Math.SQRT1_2 }) as ArcEntity;
      expect(movedArc.radius).toBeCloseTo(50, 4);
      const stretchedBottom = { ...(ready.entities.find((e) => e.id === bottomId) as LineEntity), p2: { x: 50, y: 0 } };
      const stretchedLeft = { ...(ready.entities.find((e) => e.id === leftId) as LineEntity), p2: { x: 0, y: 50 } };
      const next = commit(ready, {
        ...ready,
        entities: ready.entities.map((e) =>
          e.id === arcId ? movedArc : e.id === bottomId ? stretchedBottom : e.id === leftId ? stretchedLeft : e,
        ),
      });
      const hatch = next.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(50, 4);
      expect(maxDistanceToBoundary(hatch.loops[0], [stretchedBottom, stretchedLeft, movedArc])).toBeLessThan(0.1);
      expect(arcEndpoints(movedArc).start.x).toBeCloseTo(50, 4);
    }
  });

  it('still follows arc center when no line/polyline endpoint coincides, and moving only a composite HATCH leaves it moved', () => {
    // 1. Standalone arc (no line at center): DIMLINEAR to center still follows arc center.
    const solo = createBlankDocument('solo', 'mm');
    const arc: ArcEntity = {
      ...makeBaseProps(solo),
      id: 'a-solo',
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: 40,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    solo.entities = [arc];
    const { doc: withDim, dim: d0 } = addDimLinear(solo, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    expect(d0.assocRef1).toEqual({ entityId: 'a-solo', pointRole: 'center' });
    const stretchedSolo = runStretch(withDim, { x: 35, y: -5 }, { x: 45, y: 5 }, { x: 0, y: 0 }, { x: 20, y: 0 });
    const movedArc = stretchedSolo.entities.find((e): e is ArcEntity => e.id === 'a-solo')!;
    const movedDim = stretchedSolo.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(dist(movedDim.p1, movedArc.center)).toBeLessThan(1e-4);

    // 2. Moving ONLY the composite HATCH (boundary untouched) must NOT snap the hatch back.
    const { doc: qDoc } = makeQuarterCircleDoc();
    const { doc: withHatch, hatch: h0 } = addHatch(qDoc, { x: 15, y: 15 });
    let st: ActiveCommandState | null = startCommand('MOVE', withHatch, new Set([h0.id])).nextState!;
    st = handleCommandPoint(st!, { x: 0, y: 0 }, withHatch, 1).nextState!;
    const res = handleCommandPoint(st!, { x: 100, y: 0 }, withHatch, 1);
    const moved = commit(withHatch, res.docPatch!(withHatch));
    const h1 = moved.entities.find((e): e is HatchEntity => e.id === h0.id)!;
    const minX = Math.min(...h1.loops[0].map((p) => p.x));
    expect(minX).toBeCloseTo(100, 4);
  });
});
