import { describe, expect, it } from 'vitest';
import {
  arcEndpoints,
  dist,
  type Point2D,
} from '@geom/index';
import {
  breakEntityAtPoints,
  computeDimensionGeometry,
  createBlankDocument,
  detectFillArea,
  extendEntityAtPoint,
  lengthenEntity,
  makeBaseProps,
  stretchEntity,
  trimEntityAtPoint,
  type ArcEntity,
  type CadDocument,
  type DimensionEntity,
  type HatchEntity,
  type LineEntity,
  type SnapResult,
} from '@core/index';
import {
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandPointMeta,
} from '../../engine/commandRunner';
import {
  bindDimensionAssociations,
  polylineSegmentArc,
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
  // Arc placed BEFORE the lines so center (0,0) and start (40,0) appear first in doc.entities.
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

const baseProps = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER',
  lineweight: -1,
  ltscale: 1,
  visible: true,
} as const;

function buildTwoRooms(): CadDocument {
  const doc = createBlankDocument('TwoRooms');
  doc.entities = [
    { ...baseProps, id: 'topA', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 } },
    { ...baseProps, id: 'botA', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...baseProps, id: 'leftA', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
    { ...baseProps, id: 'midWall', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
    { ...baseProps, id: 'topB', type: 'line', p1: { x: 100, y: 100 }, p2: { x: 300, y: 100 } },
    { ...baseProps, id: 'botB', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 300, y: 0 } },
    { ...baseProps, id: 'rightB', type: 'line', p1: { x: 300, y: 0 }, p2: { x: 300, y: 100 } },
  ];
  const det = detectFillArea(doc, { x: 50, y: 50 });
  if (!det.loops) throw new Error('Expected Room A fill');
  doc.entities.push({
    ...baseProps,
    id: 'hBath',
    type: 'hatch',
    pattern: 'ANSI31',
    scale: 5,
    angle: 0,
    loops: det.loops,
    ...(det.associativeIds ? { associativeIds: det.associativeIds } : {}),
  } as HatchEntity);
  return doc;
}

function hatchRangeX(doc: CadDocument, id = 'hBath'): [number, number] {
  const h = doc.entities.find((e): e is HatchEntity => e.id === id && e.type === 'hatch')!;
  const xs = h.loops[0].map((p) => p.x);
  return [Math.round(Math.min(...xs) * 100) / 100, Math.round(Math.max(...xs) * 100) / 100];
}

describe('Dimension anchor binding & beta.38-safe STRETCH/HATCH invariants', () => {
  it('binds DIMLINEAR to what the user explicitly snapped to (center vs endpoint), otherwise prefers endpoint', () => {
    const { doc, arcId, bottomId } = makeQuarterCircleDoc();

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

    const { dim: dimTyped } = addDimLinear(doc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    expect(dimTyped.assocRef1).toEqual({ entityId: bottomId, pointRole: 'p1' });
    expect(dimTyped.assocRef2).toEqual({ entityId: bottomId, pointRole: 'p2' });
  });

  it('keeps quarter-circle DIMLINEAR at 60.00 on STRETCH while the arc end follows the line end', () => {
    const { doc: baseDoc, arcId, bottomId } = makeQuarterCircleDoc();
    const { doc: withDim } = addDimLinear(baseDoc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    const { doc: withHatch } = addHatch(withDim, { x: 15, y: 15 });

    const after = runStretch(withHatch, { x: 35, y: -5 }, { x: 45, y: 5 }, { x: 0, y: 0 }, { x: 20, y: 0 });
    const bottom = after.entities.find((e): e is LineEntity => e.id === bottomId)!;
    const arc = after.entities.find((e): e is ArcEntity => e.id === arcId)!;
    const dim = after.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;

    expect(bottom.p1).toEqual({ x: 0, y: 0 });
    expect(bottom.p2).toEqual({ x: 60, y: 0 });
    // The arc's stretched end stays on the line end; its other end stays where it was.
    const ends = arcEndpoints(arc);
    expect(dist(ends.start, { x: 60, y: 0 })).toBeLessThan(1e-6);
    expect(dist(ends.end, { x: 0, y: 40 })).toBeLessThan(1e-6);
    expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(dist(dim.p2, { x: 60, y: 0 })).toBeLessThan(1e-4);
    expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(60, 4);
  });

  it('keeps DIMLINEAR on bottom line intact during TRIM, EXTEND, BREAK, and LENGTHEN on the arc', () => {
    const { doc: baseDoc, arcId } = makeQuarterCircleDoc();
    const { doc: withDim } = addDimLinear(baseDoc, { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -15 });
    const { doc: ready } = addHatch(withDim, { x: 15, y: 15 });

    // LENGTHEN
    {
      const arc = ready.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const lengthened = lengthenEntity(arc, 'delta', -5, { x: 39.8, y: 3 })!;
      const next = commit(ready, { ...ready, entities: ready.entities.map((e) => (e.id === arcId ? lengthened : e)) });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
    }

    // TRIM
    {
      const cutter: LineEntity = { ...makeBaseProps(ready), id: 'cut', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 50 } };
      const withCutter: CadDocument = { ...ready, entities: [...ready.entities, cutter] };
      const arc = withCutter.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const trimmed = trimEntityAtPoint(withCutter, arc, { x: 39.5, y: 5 })!;
      const removeSet = new Set(trimmed.removeIds);
      const next = commit(withCutter, {
        ...withCutter,
        entities: [...withCutter.entities.filter((e) => !removeSet.has(e.id)), ...trimmed.addEntities],
      });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
    }

    // EXTEND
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

    // BREAK
    {
      const arc = ready.entities.find((e): e is ArcEntity => e.id === arcId)!;
      const pieces = breakEntityAtPoints(arc, { x: 38, y: 12 }, { x: 28, y: 28 })!;
      const next = commit(ready, { ...ready, entities: [...ready.entities.filter((e) => e.id !== arcId), ...pieces] });
      const dim = next.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dist(dim.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
      expect(dist(dim.p2, { x: 40, y: 0 })).toBeLessThan(1e-4);
    }
  });
});

describe('No side effects on untouched hatches or explicit center dims (finde-fejl-20261225-1425)', () => {
  it('Case 1: BREAK/TRIM doorway in dividing wall does NOT flood Room A hatch into Room B', () => {
    const doc = buildTwoRooms();
    const mid = doc.entities.find((e) => e.id === 'midWall')!;
    const broken = breakEntityAtPoints(mid, { x: 100, y: 30 }, { x: 100, y: 70 })!;
    const nextDoc = { ...doc, entities: [...doc.entities.filter((e) => e.id !== 'midWall'), ...broken] };
    const synced = syncAssociativeHatches(nextDoc, doc);
    expect(hatchRangeX(synced)).toEqual([0, 100]);
  });

  it('Case 2: STRETCH dividing wall past old centroid does NOT jump Room A hatch into Room B', () => {
    const doc = buildTwoRooms();
    const box = { minX: 90, minY: -10, maxX: 110, maxY: 110 };
    const sel = new Set(['topA', 'botA', 'midWall', 'topB', 'botB']);
    const nextDoc = { ...doc, entities: doc.entities.map((e) => (sel.has(e.id) ? stretchEntity(e, box, { x: -80, y: 0 }) : e)) };
    const synced = syncAssociativeHatches(nextDoc, doc);
    const [minX, maxX] = hatchRangeX(synced);
    expect(maxX).toBeLessThanOrEqual(100);
    expect(minX).toBe(0);
  });

  it('Case 3: ERASE dividing wall does NOT flood Room A hatch into Room B', () => {
    const doc = buildTwoRooms();
    const nextDoc = { ...doc, entities: doc.entities.filter((e) => e.id !== 'midWall') };
    const synced = syncAssociativeHatches(nextDoc, doc);
    expect(hatchRangeX(synced)).toEqual([0, 100]);
  });

  it('Case 4: Shared arc between two rooms stretched does NOT flood both rooms', () => {
    const docArc = createBlankDocument('ArcRooms');
    const arcPts: Point2D[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = Math.PI / 2 - (Math.PI * i) / 16;
      arcPts.push({ x: 100 + 50 * Math.cos(a), y: 50 + 50 * Math.sin(a) });
    }
    docArc.entities = [
      { ...baseProps, id: 'r_bot', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
      { ...baseProps, id: 'r_top', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 200, y: 100 } },
      { ...baseProps, id: 'r_left', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
      { ...baseProps, id: 'r_right', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 200, y: 100 } },
      { ...baseProps, id: 'shared_arc', type: 'arc', center: { x: 100, y: 50 }, radius: 50, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      {
        ...baseProps,
        id: 'hR',
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 5,
        angle: 0,
        loops: [[{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, ...arcPts]],
      },
    ];
    const boxArc = { minX: 90, minY: 90, maxX: 110, maxY: 110 };
    const afterArcStretch = {
      ...docArc,
      entities: docArc.entities.map((e) => (e.id === 'shared_arc' || e.id === 'hR' ? stretchEntity(e, boxArc, { x: 90, y: 0 }) : e)),
    };
    const syncArc = syncAssociativeHatches(afterArcStretch, docArc);
    const [minX] = hatchRangeX(syncArc, 'hR');
    expect(minX).toBeGreaterThanOrEqual(99);
  });

  it('Case 5: Corner room inside outer border — ERASE wall does NOT flood entire outer frame', () => {
    const doc = createBlankDocument('OuterFrame');
    doc.entities = [
      { ...baseProps, id: 'f1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 500, y: 0 } },
      { ...baseProps, id: 'f2', type: 'line', p1: { x: 500, y: 0 }, p2: { x: 500, y: 400 } },
      { ...baseProps, id: 'f3', type: 'line', p1: { x: 500, y: 400 }, p2: { x: 0, y: 400 } },
      { ...baseProps, id: 'f4', type: 'line', p1: { x: 0, y: 400 }, p2: { x: 0, y: 0 } },
      { ...baseProps, id: 'rTop', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 } },
      { ...baseProps, id: 'rRight', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
    ];
    const det = detectFillArea(doc, { x: 50, y: 50 });
    doc.entities.push({ ...baseProps, id: 'hBath', type: 'hatch', pattern: 'ANSI31', scale: 5, angle: 0, loops: det.loops! } as HatchEntity);
    const nextDoc = { ...doc, entities: doc.entities.filter((e) => e.id !== 'rRight') };
    const synced = syncAssociativeHatches(nextDoc, doc);
    expect(hatchRangeX(synced)).toEqual([0, 100]);
  });

  it('Case 6: Explicit Center OSNAP on arc with coincident line endpoint keeps arc center ref', () => {
    const doc = createBlankDocument('CenterOsnap');
    doc.entities = [
      { ...baseProps, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...baseProps, id: 'l2', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
      { ...baseProps, id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI / 2 },
    ];
    const rawDim: DimensionEntity = {
      ...baseProps,
      id: 'd_center',
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      textPos: { x: 50, y: -20 },
    };
    const bound = bindDimensionAssociations(rawDim, doc, 1e-2, undefined, [
      { kind: 'center', entityId: 'a1', pointIndex: 2, point: { x: 0, y: 0 } },
      { kind: 'endpoint', entityId: 'l1', pointIndex: 1, point: { x: 100, y: 0 } },
    ]);
    doc.entities.push(bound);
    const box = { minX: 80, minY: -15, maxX: 120, maxY: 25 };
    const stretched = { ...doc, entities: doc.entities.map((e) => (e.id === 'l1' || e.id === 'a1' ? stretchEntity(e, box, { x: 30, y: 0 }) : e)) };
    const synced = syncAssociativeDimensions(repairDimensionVertexRefs(doc, stretched));
    const dAfter = synced.entities.find((e): e is DimensionEntity => e.id === 'd_center')!;
    const aAfter = synced.entities.find((e): e is ArcEntity => e.id === 'a1')!;
    expect(dAfter.assocRef1).toEqual({ entityId: 'a1', pointRole: 'center' });
    expect(dAfter.p1.x).toBeCloseTo(aAfter.center.x, 3);
    expect(dAfter.p1.y).toBeCloseTo(aAfter.center.y, 3);
  });

  it('Case 7: Hidden/frozen/HIDEOBJECTS composite hatch is NOT mutated when visible walls change', () => {
    const doc = buildTwoRooms();
    doc.layers.push({ name: 'H_OFF', color: '#ef4444', colorAci: 1, linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, locked: false, frozen: false, printable: true });
    doc.layers.push({ name: 'H_FRZ', color: '#38bdf8', colorAci: 4, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: true, printable: true });
    doc.entities.push(
      { ...baseProps, id: 'h_off', layer: 'H_OFF', type: 'hatch', pattern: 'ANSI31', scale: 5, angle: 0, loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]] },
      { ...baseProps, id: 'h_frz', layer: 'H_FRZ', type: 'hatch', pattern: 'ANSI31', scale: 5, angle: 0, loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]] },
      { ...baseProps, id: 'h_entvis', visible: false, type: 'hatch', pattern: 'ANSI31', scale: 5, angle: 0, loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]] },
    );
    const synced = syncAssociativeHatches({ ...doc, entities: doc.entities.filter((e) => e.id !== 'midWall') }, doc);
    expect(hatchRangeX(synced, 'h_off')).toEqual([0, 100]);
    expect(hatchRangeX(synced, 'h_frz')).toEqual([0, 100]);
    expect(hatchRangeX(synced, 'h_entvis')).toEqual([0, 100]);
  });

  it('Case 8: DIMANGULAR measuring arc sweep keeps arc center vertex even when a line ends at center', () => {
    const doc = createBlankDocument('AngArc');
    doc.entities = [
      { ...baseProps, id: 'l_ref', type: 'line', p1: { x: 0, y: 0 }, p2: { x: -50, y: 0 } },
      { ...baseProps, id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI / 2 },
      {
        ...baseProps,
        id: 'dim_ang',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
        p3: { x: 0, y: 100 },
        textPos: { x: 50, y: 50 },
        assocRef1: { entityId: 'a1', pointRole: 'center' },
        assocRef2: { entityId: 'a1', pointRole: 'start' },
        assocRef3: { entityId: 'a1', pointRole: 'end' },
      },
    ];
    const box = { minX: 80, minY: -15, maxX: 120, maxY: 25 };
    const stretched = { ...doc, entities: doc.entities.map((e) => (e.id === 'a1' ? stretchEntity(e, box, { x: 30, y: 0 }) : e)) };
    const synced = syncAssociativeDimensions(repairDimensionVertexRefs(doc, stretched));
    const dAfter = synced.entities.find((e): e is DimensionEntity => e.id === 'dim_ang')!;
    expect(dAfter.assocRef1).toEqual({ entityId: 'a1', pointRole: 'center' });
  });

  it('Case 9: Hidden line at arc center does NOT steal repairDimensionVertexRefs', () => {
    const doc = createBlankDocument('HidLine');
    doc.layers.push({ name: 'L_HIDE', color: '#fff', colorAci: 7, linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, locked: false, frozen: false, printable: true });
    doc.entities = [
      { ...baseProps, id: 'l_hidden', layer: 'L_HIDE', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...baseProps, id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI / 2 },
      {
        ...baseProps,
        id: 'd1',
        type: 'dimension',
        dimType: 'linear',
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
        textPos: { x: 50, y: -20 },
        assocRef1: { entityId: 'a1', pointRole: 'center' },
        assocRef2: { entityId: 'a1', pointRole: 'start' },
      },
    ];
    const box = { minX: 80, minY: -15, maxX: 120, maxY: 25 };
    const stretched = { ...doc, entities: doc.entities.map((e) => (e.id === 'a1' ? stretchEntity(e, box, { x: 30, y: 0 }) : e)) };
    const synced = syncAssociativeDimensions(repairDimensionVertexRefs(doc, stretched));
    const dAfter = synced.entities.find((e): e is DimensionEntity => e.id === 'd1')!;
    expect(dAfter.assocRef1).toEqual({ entityId: 'a1', pointRole: 'center' });
  });

  it('Case 10: Solid composite hatch without holes does NOT get unwanted holes punched when boundary stretched', () => {
    const doc = createBlankDocument('PunchHole');
    doc.entities = [
      { ...baseProps, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...baseProps, id: 'l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
      { ...baseProps, id: 'l3', type: 'line', p1: { x: 100, y: 100 }, p2: { x: 0, y: 100 } },
      { ...baseProps, id: 'l4', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 0, y: 0 } },
      { ...baseProps, id: 'c_inside', type: 'circle', center: { x: 75, y: 50 }, radius: 10 },
      {
        ...baseProps,
        id: 'h_solid',
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      },
    ];
    const box = { minX: 90, minY: -10, maxX: 110, maxY: 110 };
    const nextDoc = { ...doc, entities: doc.entities.map((e) => (['l1', 'l2', 'l3'].includes(e.id) ? stretchEntity(e, box, { x: 20, y: 0 }) : e)) };
    const synced = syncAssociativeHatches(nextDoc, doc);
    expect((synced.entities.find((e) => e.id === 'h_solid') as HatchEntity).loops.length).toBe(1);
  });
});

// straek-bue-skravering-01 point 2: dimensions on exactly the stretched arc follow it; nothing else changes.
function roundedPlate(units: 'mm' | 'cm' | 'in', k: number): CadDocument {
  const doc = createBlankDocument(`plate-${units}`, units);
  const b = makeBaseProps(doc);
  const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
  doc.entities = [
    { ...b, id: 'bot', type: 'line', p1: P(0, 0), p2: P(100, 0) },
    { ...b, id: 'right', type: 'line', p1: P(100, 0), p2: P(100, 50) },
    { ...b, id: 'arcTR', type: 'arc', center: P(90, 50), radius: 10 * k, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    { ...b, id: 'top', type: 'line', p1: P(90, 60), p2: P(10, 60) },
    { ...b, id: 'arcTL', type: 'arc', center: P(10, 50), radius: 10 * k, startAngle: Math.PI / 2, endAngle: Math.PI, clockwise: false },
    { ...b, id: 'left', type: 'line', p1: P(0, 50), p2: P(0, 0) },
  ];
  return doc;
}

function addCurveDim(doc: CadDocument, cmd: 'DIMRADIUS' | 'DIMDIAMETER' | 'DIMARC', pick: Point2D, at: Point2D, px: number): CadDocument {
  let st = startCommand(cmd, doc, new Set()).nextState!;
  st = handleCommandPoint(st, pick, doc, px).nextState!;
  const res = handleCommandPoint(st, at, doc, px);
  return commit(doc, res.docPatch!(doc));
}

function stretchBy(doc: CadDocument, c1: Point2D, c2: Point2D, base: Point2D, to: Point2D, px: number): CadDocument {
  let st: ActiveCommandState | null = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st!, c1, doc, px).nextState!;
  st = handleCommandPoint(st!, c2, doc, px).nextState!;
  st = handleCommandPoint(st!, base, doc, px).nextState!;
  const res = handleCommandPoint(st!, to, doc, px);
  return commit(doc, res.docPatch!(doc));
}

function arcSweep(a: ArcEntity): { from: number; sweep: number } {
  const s = a.clockwise ? a.endAngle : a.startAngle;
  const e = a.clockwise ? a.startAngle : a.endAngle;
  let sweep = e - s;
  while (sweep <= 0) sweep += 2 * Math.PI;
  return { from: s, sweep };
}

function onArc(a: ArcEntity, p: Point2D, tol: number): boolean {
  if (Math.abs(dist(p, a.center) - a.radius) > tol) return false;
  const { from, sweep } = arcSweep(a);
  let t = Math.atan2(p.y - a.center.y, p.x - a.center.x) - from;
  while (t < 0) t += 2 * Math.PI;
  return t <= sweep + 1e-9;
}

describe('STRETCH one arc end: dimensions on that arc follow (straek-bue-skravering-01)', () => {
  for (const { units, k } of [
    { units: 'mm' as const, k: 1 },
    { units: 'cm' as const, k: 0.1 },
    { units: 'in' as const, k: 1 / 25.4 },
  ]) {
    it(`radius, diameter, arc length and linear dims on the arc end and center follow in ${units}`, () => {
      const px = 0.05 * k;
      const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
      let doc = roundedPlate(units, k);
      const rim = P(90 + 10 * Math.SQRT1_2, 50 + 10 * Math.SQRT1_2);
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(112, 72), px);
      doc = addCurveDim(doc, 'DIMDIAMETER', rim, P(80, 30), px);
      doc = addCurveDim(doc, 'DIMARC', rim, P(104, 66), px);
      // The other corner has its own radius dimension: it must not change.
      doc = addCurveDim(doc, 'DIMRADIUS', P(10 - 10 * Math.SQRT1_2, 50 + 10 * Math.SQRT1_2), P(-12, 72), px);
      // A radius whose value stands on the far side, inside the plate (opposite the arc point at 25°).
      const deg = Math.PI / 180;
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(90 + 6 * Math.cos(205 * deg), 50 + 6 * Math.sin(205 * deg)), px);
      const farId = doc.entities.filter((e) => e.type === 'dimension').at(-1)!.id;
      const endSnap: SnapResult = { point: P(100, 50), kind: 'endpoint', label: 'Endpoint', guides: [], entityId: 'arcTR', pointIndex: 0 };
      doc = addDimLinear(doc, P(0, 0), P(100, 50), P(50, -20), [null, endSnap]).doc;
      const centerSnap: SnapResult = { point: P(90, 50), kind: 'center', label: 'Center', guides: [], entityId: 'arcTR', pointIndex: 2 };
      doc = addDimLinear(doc, P(0, 0), P(90, 50), P(45, -35), [null, centerSnap]).doc;
      const dimIds = doc.entities.filter((e) => e.type === 'dimension').map((e) => e.id);
      expect(dimIds).toHaveLength(7);
      const [radId, diaId, arcLenId, otherRadId, , endLinId, centerLinId] = dimIds;
      const before = new Map(doc.entities.map((e) => [e.id, e]));

      const after = stretchBy(doc, P(95, -5), P(115, 65), P(100, 0), P(120, 0), px);
      const arc = after.entities.find((e): e is ArcEntity => e.id === 'arcTR')!;
      const ends = arcEndpoints(arc);
      expect(dist(ends.start, P(120, 50))).toBeLessThan(1e-6 * Math.max(1, k * 100));
      expect(dist(ends.end, P(90, 60))).toBeLessThan(1e-9 + 1e-9 * k);
      const get = (id: string) => after.entities.find((e): e is DimensionEntity => e.id === id)!;
      const val = (id: string) => computeDimensionGeometry(get(id), after).value;
      const tol = 1e-6 * k;

      expect(val(radId)).toBeCloseTo(arc.radius, 6);
      expect(arc.radius).toBeGreaterThan(40 * k);
      expect(dist(get(radId).p1, arc.center)).toBeLessThan(tol);
      expect(onArc(arc, get(radId).p2, tol)).toBe(true);
      expect(val(diaId)).toBeCloseTo(2 * arc.radius, 6);
      expect(onArc(arc, get(diaId).p2, tol)).toBe(true);
      // The drawn arrows (toward the value) touch the visible arc, not only the stored rim point.
      expect(onArc(arc, computeDimensionGeometry(get(radId), after).dimLineEnd, tol)).toBe(true);
      const diaGeom = computeDimensionGeometry(get(diaId), after);
      expect(onArc(arc, diaGeom.dimLineEnd, tol) || onArc(arc, diaGeom.dimLineStart, tol)).toBe(true);
      const { sweep } = arcSweep(arc);
      expect(val(arcLenId)).toBeCloseTo(arc.radius * sweep, 6);
      // The far-side value keeps pointing through the center, exactly away from the same place on the arc.
      const farEnd = computeDimensionGeometry(get(farId), after).dimLineEnd;
      expect(onArc(arc, { x: 2 * arc.center.x - farEnd.x, y: 2 * arc.center.y - farEnd.y }, tol)).toBe(true);
      expect(dist(get(endLinId).p2, P(120, 50))).toBeLessThan(tol * 10);
      expect(val(endLinId)).toBeCloseTo(120 * k, 6);
      expect(get(centerLinId).assocRef2).toEqual({ entityId: 'arcTR', pointRole: 'center' });
      expect(dist(get(centerLinId).p2, arc.center)).toBeLessThan(tol);
      expect(val(centerLinId)).toBeCloseTo(arc.center.x, 6);

      // Only the stretched objects and the dimensions on them changed.
      const changed = after.entities.filter((e) => JSON.stringify(e) !== JSON.stringify(before.get(e.id))).map((e) => e.id).sort();
      expect(changed).toEqual(['arcTR', 'bot', 'right', radId, diaId, arcLenId, farId, endLinId, centerLinId].sort());
      expect(after.entities.find((e) => e.id === otherRadId)).toBe(before.get(otherRadId));
    });
  }
});

describe('STRETCH one end of a rounded polyline corner: its dimensions stay on the arc (straek-bue-skravering-01)', () => {
  // REC 200 × 100 + FILLET R15: one closed polyline whose corners are bulge segments (CCW, 90° each).
  function filletedPlate(units: 'mm' | 'in', k: number): CadDocument {
    const doc = createBlankDocument(`pline-plate-${units}`, units);
    const b = makeBaseProps(doc);
    const t = Math.tan(Math.PI / 8);
    const V = (x: number, y: number, bulge?: number) => (bulge ? { x: x * k, y: y * k, bulge } : { x: x * k, y: y * k });
    doc.entities = [{
      ...b, id: 'plate', type: 'polyline', closed: true,
      vertices: [V(15, 0), V(185, 0, t), V(200, 15), V(200, 85, t), V(185, 100), V(15, 100, t), V(0, 85), V(0, 15, t)],
    }];
    return doc;
  }
  const segArcAsArc = (doc: CadDocument, vi: number): ArcEntity => {
    const pl = doc.entities.find((e) => e.id === 'plate')!;
    const seg = polylineSegmentArc(pl, vi)!;
    const a = Math.atan2(seg.start.y - seg.center.y, seg.start.x - seg.center.x);
    const e = Math.atan2(seg.end.y - seg.center.y, seg.end.x - seg.center.x);
    return { ...makeBaseProps(doc), id: 'seg', type: 'arc', center: seg.center, radius: seg.radius, startAngle: a, endAngle: e, clockwise: false };
  };

  for (const { units, k } of [{ units: 'mm' as const, k: 1 }, { units: 'in' as const, k: 1 / 25.4 }]) {
    it(`radius, diameter and arc length on the top-right corner follow when only its upper end moves, in ${units}`, () => {
      const px = 0.05 * k;
      const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
      let doc = filletedPlate(units, k);
      const rim = P(185 + 15 * Math.SQRT1_2, 85 + 15 * Math.SQRT1_2);
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(215, 120), px);
      doc = addCurveDim(doc, 'DIMDIAMETER', rim, P(160, 60), px);
      doc = addCurveDim(doc, 'DIMARC', rim, P(205, 110), px);
      doc = addCurveDim(doc, 'DIMRADIUS', P(15 - 15 * Math.SQRT1_2, 15 - 15 * Math.SQRT1_2), P(-20, -20), px);
      // A second radius whose value stands at another angle than the picked rim point (label placed up-right).
      const deg = Math.PI / 180;
      doc = addCurveDim(doc, 'DIMRADIUS', P(185 + 15 * Math.cos(60 * deg), 85 + 15 * Math.sin(60 * deg)),
        P(185 + 40 * Math.cos(15 * deg), 85 + 40 * Math.sin(15 * deg)), px);
      // A third radius whose value stands on the far side, inside the plate: its arrow points away from the arc,
      // through the center, before and after the stretch.
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(185 + 8 * Math.cos(205 * deg), 85 + 8 * Math.sin(205 * deg)), px);
      const dimIds = doc.entities.filter((e) => e.type === 'dimension').map((e) => e.id);
      expect(dimIds).toHaveLength(6);
      const [radId, diaId, arcLenId, otherRadId, rad2Id, rad3Id] = dimIds;
      const before = new Map(doc.entities.map((e) => [e.id, e]));
      const mirrored = (d: CadDocument, id: string, a: ArcEntity) => {
        const g = computeDimensionGeometry(d.entities.find((e): e is DimensionEntity => e.id === id)!, d);
        return onArc(a, { x: 2 * a.center.x - g.dimLineEnd.x, y: 2 * a.center.y - g.dimLineEnd.y }, 1e-6 * k);
      };
      expect(mirrored(doc, rad3Id, segArcAsArc(doc, 3))).toBe(true);

      const after = stretchBy(doc, P(180, 95), P(190, 105), P(185, 100), P(225, 100), px);
      const arc = segArcAsArc(after, 3);
      const ends = arcEndpoints(arc);
      expect(dist(ends.start, P(200, 85))).toBeLessThan(1e-9);
      expect(dist(ends.end, P(225, 100))).toBeLessThan(1e-9);
      const get = (id: string) => after.entities.find((e): e is DimensionEntity => e.id === id)!;
      const val = (id: string) => computeDimensionGeometry(get(id), after).value;
      const tol = 1e-6 * k;
      expect(val(radId)).toBeCloseTo(arc.radius, 6);
      expect(arc.radius).toBeGreaterThan(15 * k);
      expect(dist(get(radId).p1, arc.center)).toBeLessThan(tol);
      expect(onArc(arc, get(radId).p2, tol)).toBe(true);
      expect(val(diaId)).toBeCloseTo(2 * arc.radius, 6);
      expect(onArc(arc, get(diaId).p2, tol)).toBe(true);
      // The drawn arrows (toward the value) touch the visible arc, not only the stored rim point.
      expect(onArc(arc, computeDimensionGeometry(get(radId), after).dimLineEnd, tol)).toBe(true);
      const diaGeom = computeDimensionGeometry(get(diaId), after);
      expect(onArc(arc, diaGeom.dimLineEnd, tol) || onArc(arc, diaGeom.dimLineStart, tol)).toBe(true);
      expect(val(arcLenId)).toBeCloseTo(arc.radius * arcSweep(arc).sweep, 6);
      expect(val(rad2Id)).toBeCloseTo(arc.radius, 6);
      expect(onArc(arc, computeDimensionGeometry(get(rad2Id), after).dimLineEnd, tol)).toBe(true);
      expect(val(rad3Id)).toBeCloseTo(arc.radius, 6);
      expect(mirrored(after, rad3Id, arc)).toBe(true);
      // The far-side value stays inside the arc's circle, at the same share of the radius from the center.
      const t3 = get(rad3Id).textPos;
      expect(dist(t3, arc.center) / arc.radius).toBeCloseTo(8 / 15, 6);
      const changed = after.entities.filter((e) => JSON.stringify(e) !== JSON.stringify(before.get(e.id))).map((e) => e.id).sort();
      expect(changed).toEqual(['plate', radId, diaId, arcLenId, rad2Id, rad3Id].sort());
      expect(after.entities.find((e) => e.id === otherRadId)).toBe(before.get(otherRadId));
    });
  }
});
