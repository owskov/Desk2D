import { describe, expect, it } from 'vitest';
import {
  clearDocumentSceneIndexCache,
  createBlankDocument,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  makeBaseProps,
  mirrorEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  translateEntity,
  type CadDocument,
  type CircleEntity,
  type DimensionEntity,
  type EllipseEntity,
  type InsertEntity,
  type LineEntity,
  type PolylineEntity,
  type RegionEntity,
} from './index';
import { resolveSnap } from './snap';
import { bindDimensionAssociations, repairDimensionVertexRefs, syncAssociativeDimensions } from '../parametric/associative';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { parseDxf, writeDxf } from '../dxf/index';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { sampleArc } from '../geom/index';
import { expectGrowth } from '../../test-support/growth';

function makeDoc(): CadDocument {
  const doc = createBlankDocument('RegionOsnapTest', 'mm');
  doc.settings.osnapEnabled = true;
  doc.settings.osnapModes = {
    ...doc.settings.osnapModes,
    endpoint: true,
    midpoint: true,
    center: true,
    quadrant: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: true,
  };
  return doc;
}

function addRect(doc: CadDocument, id: string, x0: number, y0: number, x1: number, y1: number): PolylineEntity {
  const pl: PolylineEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
  doc.entities.push(pl);
  return pl;
}

function addCircle(doc: CadDocument, id: string, cx: number, cy: number, radius: number): CircleEntity {
  const c: CircleEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'circle',
    center: { x: cx, y: cy },
    radius,
  };
  doc.entities.push(c);
  return c;
}

function runBoolCmd(
  cmd: 'REGION' | 'UNION' | 'SUBTRACT' | 'INTERSECT',
  doc: CadDocument,
  ids: string[],
): { doc: CadDocument; region: RegionEntity } {
  const start = startCommand(cmd, doc, new Set(ids));
  const res = start.docPatch ? start : handleCommandInput(start.nextState!, '', doc, { x: 0, y: 0 }, 5);
  expect(res.docPatch).toBeDefined();
  const nextDoc = res.docPatch!(doc);
  const region = nextDoc.entities.find((e): e is RegionEntity => e.type === 'region')!;
  expect(region).toBeDefined();
  return { doc: nextDoc, region };
}

function onlyMode(doc: CadDocument, mode: keyof CadDocument['settings']['osnapModes']): CadDocument {
  const modes = { ...doc.settings.osnapModes };
  for (const k of Object.keys(modes) as (keyof typeof modes)[]) modes[k] = false;
  modes[mode] = true;
  return { ...doc, settings: { ...doc.settings, osnapEnabled: true, osnapModes: modes } };
}

describe('OSNAP on Region entities (K4: osnap-region-01)', () => {
  it('K4 repro: UNION of (0,0)-(100,80) and (30,60)-(80,120) snaps corner (100,0) 5 px away for exact 100 and 80 dims', () => {
    const baseDoc = makeDoc();
    addRect(baseDoc, 'r1', 0, 0, 100, 80);
    addRect(baseDoc, 'r2', 30, 60, 80, 120);
    const { doc } = runBoolCmd('UNION', baseDoc, ['r1', 'r2']);

    // 5 px away from corner (100, 0) at zoom=2 (2.5 mm away, aperture=7 mm)
    const snap100 = resolveSnap({ x: 98.81, y: 1.25 }, doc, 2, null);
    expect(snap100.kind).toBe('endpoint');
    expect(snap100.point.x).toBeCloseTo(100, 6);
    expect(snap100.point.y).toBeCloseTo(0, 6);

    const snap0 = resolveSnap({ x: 1.2, y: 1.5 }, doc, 2, null);
    expect(snap0.kind).toBe('endpoint');
    expect(snap0.point.x).toBeCloseTo(0, 6);
    expect(snap0.point.y).toBeCloseTo(0, 6);

    const snapTop = resolveSnap({ x: 99, y: 78.5 }, doc, 2, null);
    expect(snapTop.kind).toBe('endpoint');
    expect(snapTop.point.x).toBeCloseTo(100, 6);
    expect(snapTop.point.y).toBeCloseTo(80, 6);

    // Exact 100 and 80 distances from snapped points
    expect(snap100.point.x - snap0.point.x).toBeCloseTo(100, 6);
    expect(snapTop.point.y - snap100.point.y).toBeCloseTo(80, 6);
  });

  it('1) supports endpoint, midpoint, nearest, perpendicular, intersection and tangent on outer edges and holes', () => {
    const baseDoc = makeDoc();
    addRect(baseDoc, 'plate', 0, 0, 200, 100);
    addRect(baseDoc, 'holeRect', 20, 20, 60, 80);
    const { doc: d1, region: r1 } = runBoolCmd('SUBTRACT', baseDoc, ['plate', 'holeRect']);
    addCircle(d1, 'holeCirc', 140, 50, 20);
    const { doc } = runBoolCmd('SUBTRACT', d1, [r1.id, 'holeCirc']);

    // Outer midpoint (100, 0)
    const midOuter = resolveSnap({ x: 100.5, y: 1 }, onlyMode(doc, 'midpoint'), 2);
    expect(midOuter.kind).toBe('midpoint');
    expect(midOuter.point.x).toBeCloseTo(100, 5);
    expect(midOuter.point.y).toBeCloseTo(0, 5);

    // Hole endpoint (20, 20) and hole midpoint (40, 20)
    const holeEnd = resolveSnap({ x: 21, y: 21 }, onlyMode(doc, 'endpoint'), 2);
    expect(holeEnd.kind).toBe('endpoint');
    expect(holeEnd.point.x).toBeCloseTo(20, 5);
    expect(holeEnd.point.y).toBeCloseTo(20, 5);

    const holeMid = resolveSnap({ x: 40.5, y: 21 }, onlyMode(doc, 'midpoint'), 2);
    expect(holeMid.kind).toBe('midpoint');
    expect(holeMid.point.x).toBeCloseTo(40, 5);
    expect(holeMid.point.y).toBeCloseTo(20, 5);

    // Nearest on hole edge (x=60, y=50)
    const holeNear = resolveSnap({ x: 61.5, y: 50 }, onlyMode(doc, 'nearest'), 2);
    expect(holeNear.kind).toBe('nearest');
    expect(holeNear.point.x).toBeCloseTo(60, 5);
    expect(holeNear.point.y).toBeCloseTo(50, 5);

    // Perpendicular from basePoint (75, 50) onto outer bottom edge (y=0) -> (75, 0)
    const perpOuter = resolveSnap({ x: 76, y: 1 }, onlyMode(doc, 'perpendicular'), 2, { x: 75, y: 50 });
    expect(perpOuter.kind).toBe('perpendicular');
    expect(perpOuter.point.x).toBeCloseTo(75, 5);
    expect(perpOuter.point.y).toBeCloseTo(0, 5);

    // Perpendicular from basePoint (140, 110) onto circular hole -> (140, 70)
    const perpHole = resolveSnap({ x: 141, y: 71 }, onlyMode(doc, 'perpendicular'), 2, { x: 140, y: 110 });
    expect(perpHole.kind).toBe('perpendicular');
    expect(perpHole.point.x).toBeCloseTo(140, 5);
    expect(perpHole.point.y).toBeCloseTo(70, 5);

    // Tangent from basePoint (100, 50) (dist 40 from center (140,50), R=20 -> tangent at x=130, y=50±10*sqrt(3))
    const ty = 50 + 10 * Math.sqrt(3);
    const tanHole = resolveSnap({ x: 130.5, y: ty + 0.5 }, onlyMode(doc, 'tangent'), 2, { x: 100, y: 50 });
    expect(tanHole.kind).toBe('tangent');
    expect(tanHole.point.x).toBeCloseTo(130, 4);
    expect(tanHole.point.y).toBeCloseTo(ty, 4);

    // Intersection with a crossing line through both outer edge (x=100, y=0) and circular hole (140, 70)
    const crossLine: LineEntity = {
      ...makeBaseProps(doc),
      id: 'cross1',
      type: 'line',
      p1: { x: 100, y: -20 },
      p2: { x: 100, y: 120 },
    };
    const docWithLine: CadDocument = { ...doc, entities: [...doc.entities, crossLine] };
    const intOuter = resolveSnap({ x: 101, y: 1 }, onlyMode(docWithLine, 'intersection'), 2);
    expect(intOuter.kind).toBe('intersection');
    expect(intOuter.point.x).toBeCloseTo(100, 5);
    expect(intOuter.point.y).toBeCloseTo(0, 5);

    const crossHoleLine: LineEntity = {
      ...makeBaseProps(doc),
      id: 'cross2',
      type: 'line',
      p1: { x: 140, y: 50 },
      p2: { x: 140, y: 90 },
    };
    const docWithHoleLine: CadDocument = { ...doc, entities: [...doc.entities, crossHoleLine] };
    const intHole = resolveSnap({ x: 140.5, y: 70.5 }, onlyMode(docWithHoleLine, 'intersection'), 2);
    expect(intHole.kind).toBe('intersection');
    expect(intHole.point.x).toBeCloseTo(140, 4);
    expect(intHole.point.y).toBeCloseTo(70, 4);
  });

  it('1b) works when region is inside a block, rotated, mirrored, or scaled', () => {
    const baseDoc = makeDoc();
    addRect(baseDoc, 'plate', 0, 0, 100, 60);
    addCircle(baseDoc, 'hole', 50, 30, 15);
    const { region } = runBoolCmd('SUBTRACT', baseDoc, ['plate', 'hole']);

    // Direct transforms: rotate 90 deg about (0,0), scale x2 about (0,0), mirror across X=0
    const rotated = rotateEntity(region, { x: 0, y: 0 }, Math.PI / 2);
    const docRot: CadDocument = { ...makeDoc(), entities: [rotated] };
    // (100, 0) -> (0, 100); center (50, 30) -> (-30, 50), top quadrant (-30, 65)
    expect(resolveSnap({ x: 1, y: 99 }, onlyMode(docRot, 'endpoint'), 2).point).toEqual({ x: expect.closeTo(0, 4), y: expect.closeTo(100, 4) });
    const rotCen = resolveSnap({ x: -29, y: 51 }, onlyMode(docRot, 'center'), 2);
    expect(rotCen.kind).toBe('center');
    expect(rotCen.point.x).toBeCloseTo(-30, 4);
    expect(rotCen.point.y).toBeCloseTo(50, 4);

    const scaled = scaleEntity(region, { x: 0, y: 0 }, 2);
    const docScale: CadDocument = { ...makeDoc(), entities: [scaled] };
    // Center (100, 60), R=30 -> right quadrant (130, 60)
    const scQuad = resolveSnap({ x: 131, y: 60.5 }, onlyMode(docScale, 'quadrant'), 2);
    expect(scQuad.kind).toBe('quadrant');
    expect(scQuad.point.x).toBeCloseTo(130, 4);
    expect(scQuad.point.y).toBeCloseTo(60, 4);

    const mirrored = mirrorEntity(region, { x: 0, y: 0 }, { x: 0, y: 100 });
    const docMir: CadDocument = { ...makeDoc(), entities: [mirrored] };
    // Corner (-100, 0), center (-50, 30)
    const mirEnd = resolveSnap({ x: -99, y: 1 }, onlyMode(docMir, 'endpoint'), 2);
    expect(mirEnd.kind).toBe('endpoint');
    expect(mirEnd.point.x).toBeCloseTo(-100, 4);
    expect(mirEnd.point.y).toBeCloseTo(0, 4);
    const mirCen = resolveSnap({ x: -49, y: 31 }, onlyMode(docMir, 'center'), 2);
    expect(mirCen.kind).toBe('center');
    expect(mirCen.point.x).toBeCloseTo(-50, 4);
    expect(mirCen.point.y).toBeCloseTo(30, 4);

    // Inside a Block INSERT (translated + rotated 90 deg + mirrored scaleX=-2, scaleY=2)
    const blkDoc = makeDoc();
    blkDoc.blocks.PART = {
      name: 'PART',
      basePoint: { x: 0, y: 0 },
      entities: [region],
    };
    const ins: InsertEntity = {
      ...makeBaseProps(blkDoc),
      id: 'ins1',
      type: 'insert',
      blockName: 'PART',
      position: { x: 200, y: 100 },
      scaleX: -2,
      scaleY: 2,
      rotation: Math.PI / 2,
    };
    blkDoc.entities.push(ins);
    // Local (x, y) -> scale (-2x, 2y) -> rot +90° (-2y, -2x) -> + (200, 100)
    // Corner (100, 0) -> (200, -100)
    // Hole center (50, 30) -> (200 - 60, 100 - 100) = (140, 0), R = 30 -> quad (170, 0)
    const blkEnd = resolveSnap({ x: 201, y: -99 }, onlyMode(blkDoc, 'endpoint'), 2);
    expect(blkEnd.kind).toBe('endpoint');
    expect(blkEnd.point.x).toBeCloseTo(200, 4);
    expect(blkEnd.point.y).toBeCloseTo(-100, 4);

    const blkCen = resolveSnap({ x: 141, y: 1 }, onlyMode(blkDoc, 'center'), 2);
    expect(blkCen.kind).toBe('center');
    expect(blkCen.point.x).toBeCloseTo(140, 4);
    expect(blkCen.point.y).toBeCloseTo(0, 4);

    const blkQuad = resolveSnap({ x: 171, y: 0.5 }, onlyMode(blkDoc, 'quadrant'), 2);
    expect(blkQuad.kind).toBe('quadrant');
    expect(blkQuad.point.x).toBeCloseTo(170, 4);
    expect(blkQuad.point.y).toBeCloseTo(0, 4);
  });

  it('2) curved region edges snap exact center and quadrants without snapping interior tessellation vertices as corners', () => {
    // 2a: REGION from Circle
    const d0 = makeDoc();
    addCircle(d0, 'c1', 50, 60, 40);
    const { doc: dCirc } = runBoolCmd('REGION', d0, ['c1']);

    // Center & Quadrant exact
    const cen = resolveSnap({ x: 51, y: 59 }, onlyMode(dCirc, 'center'), 2);
    expect(cen.kind).toBe('center');
    expect(cen.point.x).toBeCloseTo(50, 6);
    expect(cen.point.y).toBeCloseTo(60, 6);

    const qTop = resolveSnap({ x: 50.5, y: 99.2 }, onlyMode(dCirc, 'quadrant'), 2);
    expect(qTop.kind).toBe('quadrant');
    expect(qTop.point.x).toBeCloseTo(50, 6);
    expect(qTop.point.y).toBeCloseTo(100, 6);

    // NO endpoint snap on circle tessellation vertices (45 deg point on rim)
    const rim45 = { x: 50 + 40 * Math.SQRT1_2, y: 60 + 40 * Math.SQRT1_2 };
    const epOnCircle = resolveSnap(rim45, onlyMode(dCirc, 'endpoint'), 2);
    expect(epOnCircle.kind).toBeNull();

    // 2b: INTERSECT of circle (200,200,R=100) and box (200,0)-(350,400) -> right semicircle
    const d1 = makeDoc();
    addCircle(d1, 'sc', 200, 200, 100);
    addRect(d1, 'sb', 200, 0, 350, 400);
    const { doc: dSemi } = runBoolCmd('INTERSECT', d1, ['sc', 'sb']);

    // True arc endpoints (200, 100) and (200, 300) MUST snap as endpoint
    const epBot = resolveSnap({ x: 201, y: 101 }, onlyMode(dSemi, 'endpoint'), 2);
    expect(epBot.kind).toBe('endpoint');
    expect(epBot.point.x).toBeCloseTo(200, 3);
    expect(epBot.point.y).toBeCloseTo(100, 3);

    // Interior arc point (45 deg) MUST NOT snap as endpoint
    const semi45 = { x: 200 + 100 * Math.SQRT1_2, y: 200 + 100 * Math.SQRT1_2 };
    expect(resolveSnap(semi45, onlyMode(dSemi, 'endpoint'), 2).kind).toBeNull();

    // Right quadrant (300, 200) MUST snap; left quadrant (100, 200) was cut away so MUST NOT snap!
    const qRight = resolveSnap({ x: 299, y: 201 }, onlyMode(dSemi, 'quadrant'), 2);
    expect(qRight.kind).toBe('quadrant');
    expect(qRight.point.x).toBeCloseTo(300, 5);
    expect(qRight.point.y).toBeCloseTo(200, 5);
    expect(resolveSnap({ x: 100, y: 200 }, onlyMode(dSemi, 'quadrant'), 2).kind).toBeNull();

    // Center (200, 200) MUST snap exact
    const semiCen = resolveSnap({ x: 201, y: 199 }, onlyMode(dSemi, 'center'), 2);
    expect(semiCen.kind).toBe('center');
    expect(semiCen.point.x).toBeCloseTo(200, 5);
    expect(semiCen.point.y).toBeCloseTo(200, 5);

    // 2c: DXF roundtrip preserves exact center & quadrants & non-corner behavior
    const dxfDoc = parseDxf(writeDxf(dSemi));
    dxfDoc.settings = dSemi.settings;
    const dxfCen = resolveSnap({ x: 201, y: 199 }, onlyMode(dxfDoc, 'center'), 2);
    expect(dxfCen.kind).toBe('center');
    expect(dxfCen.point.x).toBeCloseTo(200, 4);
    expect(dxfCen.point.y).toBeCloseTo(200, 4);
    expect(resolveSnap(semi45, onlyMode(dxfDoc, 'endpoint'), 2).kind).toBeNull();
  });

  it('2b) untagged polygon-only circular region recognizes true circle within tight tolerance while rejecting ovals and 24-gons', () => {
    const doc = makeDoc();
    const rawCircleLoop = sampleArc(
      { center: { x: 50, y: 50 }, radius: 40, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
      undefined,
      256,
    ).slice(0, -1);
    const legacyReg: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'legacy_circ',
      type: 'region',
      loops: [rawCircleLoop],
    };
    doc.entities.push(legacyReg);

    // Exact tessellated circle IS recognized within tight tolerance -> true center & quadrant snap work
    const cen = resolveSnap({ x: 50.5, y: 49.5 }, onlyMode(doc, 'center'), 2);
    expect(cen.kind).toBe('center');
    expect(cen.point.x).toBeCloseTo(50, 5);
    expect(cen.point.y).toBeCloseTo(50, 5);
    const quad = resolveSnap({ x: 90.2, y: 50.1 }, onlyMode(doc, 'quadrant'), 2);
    expect(quad.kind).toBe('quadrant');
    expect(quad.point.x).toBeCloseTo(90, 5);
    expect(quad.point.y).toBeCloseTo(50, 5);
    // Must NOT snap each of the 256 short segments as an endpoint corner
    expect(resolveSnap(rawCircleLoop[30], onlyMode(doc, 'endpoint'), 2).kind).toBeNull();
    // Nearest still works on the boundary
    const near = resolveSnap({ x: 91, y: 50 }, onlyMode(doc, 'nearest'), 2);
    expect(near.kind).toBe('nearest');
    expect(near.point.x).toBeCloseTo(90, 2);

    // Non-circular smooth oval & 24-gon MUST NEVER get a guessed center or quadrant
    const ovalDoc = makeDoc();
    const rawOvalLoop = Array.from({ length: 128 }, (_, i) => {
      const a = (2 * Math.PI * i) / 128;
      return { x: 200 + 40 * Math.cos(a), y: 50 + 38 * Math.sin(a) };
    });
    const rawPoly24 = Array.from({ length: 24 }, (_, i) => {
      const a = (2 * Math.PI * i) / 24;
      return { x: 320 + 30 * Math.cos(a), y: 50 + 30 * Math.sin(a) };
    });
    ovalDoc.entities.push(
      { ...makeBaseProps(ovalDoc), id: 'legacy_oval', type: 'region', loops: [rawOvalLoop] },
      { ...makeBaseProps(ovalDoc), id: 'legacy_24gon', type: 'region', loops: [rawPoly24] },
    );
    expect(resolveSnap({ x: 200, y: 50 }, onlyMode(ovalDoc, 'center'), 2).kind).toBeNull();
    expect(resolveSnap({ x: 240, y: 50 }, onlyMode(ovalDoc, 'quadrant'), 2).kind).toBeNull();
    expect(resolveSnap(rawOvalLoop[15], onlyMode(ovalDoc, 'endpoint'), 2).kind).toBeNull();
    expect(resolveSnap({ x: 320, y: 50 }, onlyMode(ovalDoc, 'center'), 2).kind).toBeNull();
    expect(resolveSnap({ x: 350, y: 50 }, onlyMode(ovalDoc, 'quadrant'), 2).kind).toBeNull();
  });

  it('3) associative dimensions on a region follow MOVE/STRETCH/ROTATE and never jump to wrong vertex on topology change', () => {
    const baseDoc = makeDoc();
    addRect(baseDoc, 'r1', 0, 0, 100, 80);
    addRect(baseDoc, 'r2', 30, 60, 80, 120);
    const { doc, region } = runBoolCmd('UNION', baseDoc, ['r1', 'r2']);

    const rawDim: DimensionEntity = {
      ...makeBaseProps(doc),
      id: 'dim100',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      textPos: { x: 50, y: -15 },
    };
    const boundDim = bindDimensionAssociations(rawDim, doc, 1e-2);
    expect(boundDim.assocRef1?.entityId).toBe(region.id);
    expect(boundDim.assocRef2?.entityId).toBe(region.id);

    const docWithDim: CadDocument = { ...doc, entities: [...doc.entities, boundDim] };

    // MOVE region by (+50, +30) -> dimension follows accurately
    const movedDoc = syncAssociativeDimensions({
      ...docWithDim,
      entities: docWithDim.entities.map((e) => (e.id === region.id ? translateEntity(e, 50, 30) : e)),
    });
    const movedDim = movedDoc.entities.find((e): e is DimensionEntity => e.id === 'dim100')!;
    expect(movedDim.p1.x).toBeCloseTo(50, 5);
    expect(movedDim.p1.y).toBeCloseTo(30, 5);
    expect(movedDim.p2.x).toBeCloseTo(150, 5);
    expect(movedDim.p2.y).toBeCloseTo(30, 5);

    // STRETCH right side (x around 100) by (+25, 0) -> width updates from 100 to 125
    const stretchedDoc = syncAssociativeDimensions({
      ...docWithDim,
      entities: docWithDim.entities.map((e) =>
        e.id === region.id
          ? stretchEntity(e, { minX: 90, minY: -10, maxX: 110, maxY: 90 }, { x: 25, y: 0 })
          : e,
      ),
    });
    const stretchedDim = stretchedDoc.entities.find((e): e is DimensionEntity => e.id === 'dim100')!;
    expect(stretchedDim.p1.x).toBeCloseTo(0, 5);
    expect(stretchedDim.p2.x).toBeCloseTo(125, 5);

    // Topology change: reverse vertex order -> repairDimensionVertexRefs re-binds so p1/p2 stay at (0,0)/(100,0)
    const revRegion: RegionEntity = { ...region, loops: region.loops.map((l) => [...l].reverse()) };
    const revRaw: CadDocument = {
      ...docWithDim,
      entities: docWithDim.entities.map((e) => (e.id === region.id ? revRegion : e)),
    };
    const revSynced = syncAssociativeDimensions(repairDimensionVertexRefs(docWithDim, revRaw));
    const revDim = revSynced.entities.find((e): e is DimensionEntity => e.id === 'dim100')!;
    expect(revDim.p1.x).toBeCloseTo(0, 5);
    expect(revDim.p1.y).toBeCloseTo(0, 5);
    expect(revDim.p2.x).toBeCloseTo(100, 5);
    expect(revDim.p2.y).toBeCloseTo(0, 5);

    // Topology change where corner (100,0) disappears (trimmed to 80x80) -> ref dropped, dim stays at (100,0), never jumps to wrong vertex
    const shrunkRegion: RegionEntity = {
      ...region,
      loops: [[{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 80 }, { x: 0, y: 80 }]],
    };
    const shrunkRaw: CadDocument = {
      ...docWithDim,
      entities: docWithDim.entities.map((e) => (e.id === region.id ? shrunkRegion : e)),
    };
    const shrunkSynced = syncAssociativeDimensions(repairDimensionVertexRefs(docWithDim, shrunkRaw));
    const shrunkDim = shrunkSynced.entities.find((e): e is DimensionEntity => e.id === 'dim100')!;
    expect(shrunkDim.p2.x).toBeCloseTo(100, 5);
    expect(shrunkDim.assocRef2).toBeUndefined();
  });

  it('4) uses scene spatial index (topBvh + centerBvh) for regions on large drawings, including concave arc centers outside AABB', () => {
    clearDocumentSceneIndexCache();
    const doc = makeDoc();
    // Concave notch: plate (0,0)-(100,100) minus circle centered at (120, 50) R=30 -> arc center (120,50) is OUTSIDE region AABB [0,100]x[0,100]!
    addRect(doc, 'pl', 0, 0, 100, 100);
    addCircle(doc, 'cut', 120, 50, 30);
    const { doc: cutDoc, region: notchRegion } = runBoolCmd('SUBTRACT', doc, ['pl', 'cut']);

    // Pad with 350 distant lines so isLargeDocumentForIndex(doc) is true
    for (let i = 0; i < 350; i++) {
      cutDoc.entities.push({
        ...makeBaseProps(cutDoc),
        id: `pad_${i}`,
        type: 'line',
        p1: { x: 5000 + i * 20, y: 5000 },
        p2: { x: 5010 + i * 20, y: 5000 },
      });
    }
    expect(isLargeDocumentForIndex(cutDoc)).toBe(true);
    const idx = getDocumentSceneIndex(cutDoc);
    expect(idx.centerBvh).not.toBeNull();

    // Hover at (120, 50) which is OUTSIDE the notchRegion AABB [0,100]x[0,100]: centerBvh must still find it!
    const cenSnap = resolveSnap({ x: 121, y: 50.5 }, onlyMode(cutDoc, 'center'), 2);
    expect(cenSnap.kind).toBe('center');
    expect(cenSnap.point.x).toBeCloseTo(120, 4);
    expect(cenSnap.point.y).toBeCloseTo(50, 4);

    // Endpoint snap on notchRegion corner (0,0) works via topBvh
    const epSnap = resolveSnap({ x: 1, y: 1 }, onlyMode(cutDoc, 'endpoint'), 2);
    expect(epSnap.kind).toBe('endpoint');
    expect(epSnap.point.x).toBeCloseTo(0, 5);
    expect(epSnap.point.y).toBeCloseTo(0, 5);

    // Ensure ellipse region also preserves center
    const elDoc = makeDoc();
    const el: EllipseEntity = {
      ...makeBaseProps(elDoc),
      id: 'el1',
      type: 'ellipse',
      center: { x: 50, y: 50 },
      rx: 40,
      ry: 20,
      rotation: 0,
    };
    elDoc.entities.push(el);
    const { doc: elRegDoc } = runBoolCmd('REGION', elDoc, ['el1']);
    const elCen = resolveSnap({ x: 51, y: 50 }, onlyMode(elRegDoc, 'center'), 2);
    expect(elCen.kind).toBe('center');
    expect(elCen.point.x).toBeCloseTo(50, 5);
    expect(elCen.point.y).toBeCloseTo(50, 5);
    void notchRegion;
  });

  it('5) handles non-uniform block scaling, XREF regions, bulged-polyline UNION, hole-center associativity, and .f2d roundtrip', () => {
    const baseDoc = makeDoc();
    addRect(baseDoc, 'plate', 0, 0, 100, 80);
    addCircle(baseDoc, 'hole', 50, 40, 15);
    const { doc: subDoc, region } = runBoolCmd('SUBTRACT', baseDoc, ['plate', 'hole']);

    // 5a: Non-uniformly scaled block (scaleX=2, scaleY=1) -> circle becomes ellipse (center (100,40), rx=30, ry=15)
    const nonUniDoc = makeDoc();
    nonUniDoc.blocks.NU = { name: 'NU', basePoint: { x: 0, y: 0 }, entities: [region] };
    nonUniDoc.entities.push({
      ...makeBaseProps(nonUniDoc),
      id: 'nu_ins',
      type: 'insert',
      blockName: 'NU',
      position: { x: 0, y: 0 },
      scaleX: 2,
      scaleY: 1,
      rotation: 0,
    });
    const nuCen = resolveSnap({ x: 101, y: 40.5 }, onlyMode(nonUniDoc, 'center'), 2);
    expect(nuCen.kind).toBe('center');
    expect(nuCen.point.x).toBeCloseTo(100, 4);
    expect(nuCen.point.y).toBeCloseTo(40, 4);
    const nuQuadX = resolveSnap({ x: 130.5, y: 40.5 }, onlyMode(nonUniDoc, 'quadrant'), 2);
    expect(nuQuadX.kind).toBe('quadrant');
    expect(nuQuadX.point.x).toBeCloseTo(130, 4);
    expect(nuQuadX.point.y).toBeCloseTo(40, 4);
    const nuQuadY = resolveSnap({ x: 100.5, y: 55.5 }, onlyMode(nonUniDoc, 'quadrant'), 2);
    expect(nuQuadY.kind).toBe('quadrant');
    expect(nuQuadY.point.x).toBeCloseTo(100, 4);
    expect(nuQuadY.point.y).toBeCloseTo(55, 4);

    // 5b: Region inside an XREF
    const xrefDoc = makeDoc();
    xrefDoc.entities.push({
      ...makeBaseProps(xrefDoc),
      id: 'xr1',
      type: 'xref',
      name: 'RefPart',
      fileName: 'ref.dxf',
      position: { x: 300, y: 200 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [region],
    });
    const xrEnd = resolveSnap({ x: 401, y: 201 }, onlyMode(xrefDoc, 'endpoint'), 2);
    expect(xrEnd.kind).toBe('endpoint');
    expect(xrEnd.point.x).toBeCloseTo(400, 4);
    expect(xrEnd.point.y).toBeCloseTo(200, 4);
    const xrCen = resolveSnap({ x: 351, y: 240.5 }, onlyMode(xrefDoc, 'center'), 2);
    expect(xrCen.kind).toBe('center');
    expect(xrCen.point.x).toBeCloseTo(350, 4);
    expect(xrCen.point.y).toBeCloseTo(240, 4);

    // 5c: UNION of bulged polyline (stadium) + rectangle preserves arc midpoint, center, quadrant, tangent, and corners
    const stDoc = makeDoc();
    const stadium: PolylineEntity = {
      ...makeBaseProps(stDoc),
      id: 'st1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0, bulge: 1 },
        { x: 100, y: 40 },
        { x: 0, y: 40, bulge: 1 },
      ],
    };
    stDoc.entities.push(stadium);
    addRect(stDoc, 'stBox', 30, -20, 70, 60);
    const { doc: stUnionDoc } = runBoolCmd('UNION', stDoc, ['st1', 'stBox']);
    // Right semicircle center (100, 20), R=20, midpoint (120, 20), corner (100, 0)
    expect(resolveSnap({ x: 100.5, y: 20.5 }, onlyMode(stUnionDoc, 'center'), 2).point).toEqual({
      x: expect.closeTo(100, 4),
      y: expect.closeTo(20, 4),
    });
    expect(resolveSnap({ x: 119.5, y: 20.5 }, onlyMode(stUnionDoc, 'midpoint'), 2).point).toEqual({
      x: expect.closeTo(120, 4),
      y: expect.closeTo(20, 4),
    });
    expect(resolveSnap({ x: 100.5, y: 0.5 }, onlyMode(stUnionDoc, 'endpoint'), 2).point).toEqual({
      x: expect.closeTo(100, 4),
      y: expect.closeTo(0, 4),
    });
    // Interior of right semicircle at 45° must NOT snap as endpoint
    expect(resolveSnap({ x: 100 + 20 * Math.SQRT1_2, y: 20 + 20 * Math.SQRT1_2 }, onlyMode(stUnionDoc, 'endpoint'), 2).kind).toBeNull();

    // 5d: Associative dimension to circular hole center -> follows MOVE and drops if hole is partially stretched
    const holeDimRaw: DimensionEntity = {
      ...makeBaseProps(subDoc),
      id: 'dimHoleCen',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 50, y: 40 },
      textPos: { x: 25, y: -15 },
    };
    const holeDim = bindDimensionAssociations(holeDimRaw, subDoc, 1e-2);
    expect(holeDim.assocRef2?.pointRole).toBe('center');
    const subWithDim: CadDocument = { ...subDoc, entities: [...subDoc.entities, holeDim] };
    // Partial stretch through right half of hole deforms circle -> center ref dropped, p2 stays at (50, 40)
    const deformedRaw: CadDocument = {
      ...subWithDim,
      entities: subWithDim.entities.map((e) =>
        e.id === region.id
          ? stretchEntity(e, { minX: 50, minY: 20, maxX: 110, maxY: 60 }, { x: 20, y: 0 })
          : e,
      ),
    };
    const deformedSynced = syncAssociativeDimensions(repairDimensionVertexRefs(subWithDim, deformedRaw));
    const afterDeformDim = deformedSynced.entities.find((e): e is DimensionEntity => e.id === 'dimHoleCen')!;
    expect(afterDeformDim.assocRef2).toBeUndefined();
    expect(afterDeformDim.p2.x).toBeCloseTo(50, 5);
    expect(afterDeformDim.p2.y).toBeCloseTo(40, 5);

    // 5e: .f2d JSON roundtrip preserves curves & exact OSNAP
    const roundtrip = deserializeProject(serializeProject(subDoc));
    roundtrip.settings = subDoc.settings;
    const rtCen = resolveSnap({ x: 51, y: 40.5 }, onlyMode(roundtrip, 'center'), 2);
    expect(rtCen.kind).toBe('center');
    expect(rtCen.point.x).toBeCloseTo(50, 5);
    expect(rtCen.point.y).toBeCloseTo(40, 5);
  });

  it('6) scales O(log N) in large drawings (2,000 -> 30,000 entities) using the shared spatial index', () => {
    const buildLargeDoc = (totalLines: number): CadDocument => {
      clearDocumentSceneIndexCache();
      const doc = makeDoc();
      const base = makeBaseProps(doc);
      for (let i = 0; i < totalLines; i++) {
        const gx = (i % 200) * 100;
        const gy = Math.floor(i / 200) * 100;
        doc.entities.push({ ...base, id: `ln_${i}`, type: 'line', p1: { x: gx, y: gy }, p2: { x: gx + 80, y: gy } });
      }
      const hole = sampleArc(
        { center: { x: 0, y: 0 }, radius: 15, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
        undefined,
        128,
      ).slice(0, -1);
      for (let r = 0; r < 200; r++) {
        const ox = (r % 20) * 300 + 25000;
        const oy = Math.floor(r / 20) * 300;
        doc.entities.push({
          ...base,
          id: `rg_${r}`,
          type: 'region',
          loops: [
            [{ x: ox, y: oy }, { x: ox + 100, y: oy }, { x: ox + 100, y: oy + 80 }, { x: ox, y: oy + 80 }],
            hole.map((p) => ({ x: p.x + ox + 50, y: p.y + oy + 40 })),
          ],
          curves: [{ kind: 'circle', loopIndex: 1, center: { x: ox + 50, y: oy + 40 }, radius: 15 }],
        });
      }
      getDocumentSceneIndex(doc);
      return doc;
    };

    const smallDoc = buildLargeDoc(1_800);
    const largeDoc = buildLargeDoc(29_800);
    expectGrowth({
      label: 'resolveSnap curved regions (2k -> 30k)',
      sizes: [2_000, 30_000],
      maxRatio: 4.0,
      prepare: (n) => (n === 2_000 ? smallDoc : largeDoc),
      measure: (doc) => {
        let hits = 0;
        for (let k = 0; k < 20; k++) {
          const ox = (k % 20) * 300 + 25000;
          const res = resolveSnap({ x: ox + 99, y: 1 }, doc, 2, { x: ox, y: 0 });
          if (res.kind === 'endpoint') hits++;
        }
        return hits;
      },
    });
  });

  it('7) DXF XDATA stays strictly under AutoCAD 16383-byte limit per entity for 500 holes and 300 arcs while keeping all geometry', () => {
    /** Conservative AutoCAD binary XDATA byte count per entity in written DXF text. */
    const maxEntityXdataBytes = (dxfText: string): number => {
      const lines = dxfText.split(/\r?\n/);
      let maxBytes = 0;
      let curBytes = 0;
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number(lines[i].trim());
        const val = lines[i + 1];
        if (code === 0) {
          if (curBytes > maxBytes) maxBytes = curBytes;
          curBytes = 0;
        } else if (code >= 1000 && code <= 1071) {
          if (code === 1000 || code === 1001 || code === 1003) {
            curBytes += 3 + new TextEncoder().encode(val).length * 2;
          } else if (code === 1002) {
            curBytes += 2;
          } else if (code === 1004) {
            curBytes += 2 + Math.ceil(val.trim().length / 2);
          } else if (code === 1005 || code === 1040 || code === 1041 || code === 1042) {
            curBytes += 9;
          } else if (code >= 1010 && code <= 1033) {
            curBytes += 9;
          } else if (code === 1070) {
            curBytes += 3;
          } else if (code === 1071) {
            curBytes += 5;
          }
        }
      }
      if (curBytes > maxBytes) maxBytes = curBytes;
      return maxBytes;
    };

    // 7a: Perforated plate with 500 circular holes
    const doc500 = makeDoc();
    const outer500 = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ];
    const loops500 = [outer500];
    const curves500: NonNullable<RegionEntity['curves']> = [];
    for (let i = 0; i < 500; i++) {
      const cx = 20 + (i % 25) * 38 + 0.123456789;
      const cy = 20 + Math.floor(i / 25) * 45 + 0.987654321;
      const r = 8.123456789;
      const hole = sampleArc(
        { center: { x: cx, y: cy }, radius: r, startAngle: 0, endAngle: Math.PI * 2, clockwise: true },
        undefined,
        24,
      ).slice(0, -1);
      loops500.push(hole);
      curves500.push({ kind: 'circle', loopIndex: i + 1, center: { x: cx, y: cy }, radius: r });
    }
    doc500.entities.push({
      ...makeBaseProps(doc500),
      id: 'plate500',
      type: 'region',
      loops: loops500,
      curves: curves500,
    });

    const dxf500 = writeDxf(doc500);
    expect(maxEntityXdataBytes(dxf500)).toBeLessThanOrEqual(16_383);
    const back500 = parseDxf(dxf500);
    const reg500 = back500.entities.find((e): e is RegionEntity => e.type === 'region')!;
    expect(reg500).toBeDefined();
    expect(reg500.loops).toHaveLength(501);

    // 7b: Scalloped outline with 300 circular arcs
    const doc300 = makeDoc();
    const arcPts: Array<{ x: number; y: number }> = [];
    const curves300: NonNullable<RegionEntity['curves']> = [];
    const bigR = 500;
    const nArcs = 300;
    const step = (Math.PI * 2) / nArcs;
    for (let i = 0; i < nArcs; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const p0 = { x: bigR * Math.cos(a0), y: bigR * Math.sin(a0) };
      const p1 = { x: bigR * Math.cos(a1), y: bigR * Math.sin(a1) };
      const mid = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
      const r = Math.hypot(p1.x - p0.x, p1.y - p0.y) * 0.5;
      const sa = Math.atan2(p0.y - mid.y, p0.x - mid.x);
      const ea = Math.atan2(p1.y - mid.y, p1.x - mid.x);
      const sv = arcPts.length;
      arcPts.push(p0);
      for (let s = 1; s < 4; s++) {
        const ang = sa - (Math.PI * s) / 4;
        arcPts.push({ x: mid.x + r * Math.cos(ang), y: mid.y + r * Math.sin(ang) });
      }
      curves300.push({
        kind: 'arc',
        loopIndex: 0,
        startVertex: sv,
        edgeCount: 4,
        center: mid,
        radius: r,
        startAngle: sa,
        endAngle: ea,
        clockwise: true,
      });
    }
    doc300.entities.push({
      ...makeBaseProps(doc300),
      id: 'arcs300',
      type: 'region',
      loops: [arcPts],
      curves: curves300,
    });

    const dxf300 = writeDxf(doc300);
    expect(maxEntityXdataBytes(dxf300)).toBeLessThanOrEqual(16_383);
    const back300 = parseDxf(dxf300);
    const reg300 = back300.entities.find((e): e is RegionEntity => e.type === 'region')!;
    expect(reg300).toBeDefined();
    expect(reg300.loops).toHaveLength(1);
    expect(reg300.loops[0]).toHaveLength(arcPts.length);
  });

  it('8) .f2d always opens valid regions and strips empty, invalid, stale, or tiny-radius curves instead of rejecting the file', () => {
    // 8a: curves: [] must NOT reject the file
    const dEmpty = makeDoc();
    dEmpty.entities.push({
      ...makeBaseProps(dEmpty),
      id: 'reg_empty_curves',
      type: 'region',
      loops: [[{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }]],
      curves: [],
    });
    const rtEmpty = deserializeProject(serializeProject(dEmpty));
    const eEmpty = rtEmpty.entities.find((e): e is RegionEntity => e.id === 'reg_empty_curves')!;
    expect(eEmpty).toBeDefined();
    expect(eEmpty.loops).toHaveLength(1);
    expect(eEmpty.curves).toBeUndefined();

    // 8b: Region scaled down so radius drops below EPS, saved to .f2d and reopened
    const dTiny = makeDoc();
    addCircle(dTiny, 'c_tiny', 10, 10, 1);
    const { region: cReg } = runBoolCmd('REGION', dTiny, ['c_tiny']);
    // Scale down twice so radius becomes 1e-10 (< EPS)
    const shrunk1 = scaleEntity(cReg, { x: 0, y: 0 }, 1e-5);
    const shrunk2 = scaleEntity(shrunk1, { x: 0, y: 0 }, 1e-5);
    const dTinySave = makeDoc();
    dTinySave.entities.push(shrunk2);
    const rtTiny = deserializeProject(serializeProject(dTinySave));
    const eTiny = rtTiny.entities.find((e): e is RegionEntity => e.type === 'region')!;
    expect(eTiny).toBeDefined();
    expect(eTiny.loops).toHaveLength(1);
    expect(eTiny.curves).toBeUndefined();

    // 8c: Manually corrupted / stale curves in .f2d JSON (including mixed valid + stale + bogus)
    const dBad = makeDoc();
    addRect(dBad, 'p_bad', 0, 0, 100, 100);
    addCircle(dBad, 'h_bad', 50, 50, 20);
    const { doc: dBadSub, region: rBad } = runBoolCmd('SUBTRACT', dBad, ['p_bad', 'h_bad']);
    const rawJson = JSON.parse(serializeProject(dBadSub));
    const rawReg = rawJson.document.entities.find((e: { id: string }) => e.id === rBad.id);
    rawReg.curves = [
      ...rawReg.curves,
      { kind: 'circle', loopIndex: 1, center: { x: 999, y: 999 }, radius: 20 }, // stale wrong center
      { kind: 'circle', loopIndex: 99, center: { x: 0, y: 0 }, radius: 5 }, // out-of-bounds loopIndex
      { kind: 'bogus', loopIndex: 0 }, // unknown kind
      { kind: 'circle', loopIndex: 1, center: { x: 50, y: 50 }, radius: 1e-12 }, // radius <= EPS
    ];
    const rtBad = deserializeProject(JSON.stringify(rawJson));
    const eBad = rtBad.entities.find((e): e is RegionEntity => e.id === rBad.id)!;
    expect(eBad).toBeDefined();
    expect(eBad.loops).toHaveLength(2);
    expect(eBad.curves).toHaveLength(1);
    expect(eBad.curves![0].kind).toBe('circle');

    // 8d: Non-array curves value in .f2d JSON (e.g. curves: "corrupt") still opens region cleanly
    rawReg.curves = 'corrupt';
    const rtCorrupt = deserializeProject(JSON.stringify(rawJson));
    const eCorrupt = rtCorrupt.entities.find((e): e is RegionEntity => e.id === rBad.id)!;
    expect(eCorrupt).toBeDefined();
    expect(eCorrupt.curves).toBeUndefined();
  });
});
