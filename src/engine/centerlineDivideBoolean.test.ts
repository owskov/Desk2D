import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createCenterLineBetweenLines,
  createCenterMark,
  divideOrMeasureEntity,
  divideOrMeasureWithBlock,
  makeBaseProps,
  type CadDocument,
  type CircleEntity,
  type LineEntity,
  type PointEntity,
  type PolylineEntity,
  type RegionEntity,
} from '@core/index';
import { dist, polygonSignedArea } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

function makeDoc(units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument('Test', units);
  return doc;
}

function addLine(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  const line: LineEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'line',
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
  doc.entities.push(line);
  return line;
}

function lineAngleDeg(l: LineEntity): number {
  const a = (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
  return ((a % 180) + 180) % 180;
}

describe('K1: CENTERLINE angle bisector, unit-scaled extension, and targets', () => {
  it('bisects unequal perpendicular lines at exact 45° matching AutoCAD LT', () => {
    const doc = makeDoc('mm');
    const l1 = addLine(doc, 'l1', 0, 0, 20, 0);
    const l2 = addLine(doc, 'l2', 0, 0, 0, 100);
    const cl = createCenterLineBetweenLines(l1, l2, doc);

    expect(lineAngleDeg(cl)).toBeCloseTo(45, 4);
    expect(cl.p1.x).toBeCloseTo(-2.474874, 4);
    expect(cl.p1.y).toBeCloseTo(-2.474874, 4);
    expect(cl.p2.x).toBeCloseTo(19.14154, 4);
    expect(cl.p2.y).toBeCloseTo(19.14154, 4);
    expect(dist(cl.p1, cl.p2)).toBeCloseTo(30.570226, 4);
  });

  it('bisects perpendicular lines drawn in opposite directions at +45° through the corner', () => {
    const doc = makeDoc('mm');
    const l1 = addLine(doc, 'l1', 200, 0, 300, 0);
    const l2 = addLine(doc, 'l2', 200, 100, 200, 0);
    const cl = createCenterLineBetweenLines(l1, l2, doc);

    expect(lineAngleDeg(cl)).toBeCloseTo(45, 4);
    expect(cl.p1.x).toBeCloseTo(197.525126, 4);
    expect(cl.p1.y).toBeCloseTo(-2.474874, 4);
    expect(cl.p2.x).toBeCloseTo(252.474874, 4);
    expect(cl.p2.y).toBeCloseTo(52.474874, 4);
    expect(dist(cl.p1, cl.p2)).toBeCloseTo(77.710678, 4);
  });

  it('bisects unequal 45° angled lines at exact 22.5°', () => {
    const doc = makeDoc('mm');
    const l1 = addLine(doc, 'l1', 150, 100, 250, 100);
    const l2 = addLine(doc, 'l2', 150, 100, 250, 200);
    const cl = createCenterLineBetweenLines(l1, l2, doc);

    expect(lineAngleDeg(cl)).toBeCloseTo(22.5, 4);
    expect(dist(cl.p1, cl.p2)).toBeCloseTo(115.23922, 4);
  });

  it('bisects non-touching angled lines and nearly parallel lines accurately', () => {
    const doc = makeDoc('mm');
    const a1 = addLine(doc, 'a1', 300, 400, 360, 400);
    const a2 = addLine(doc, 'a2', 300, 430, 360, 460);
    const clA = createCenterLineBetweenLines(a1, a2, doc);
    expect(lineAngleDeg(clA)).toBeCloseTo(13.2825, 3);
    expect(dist(clA.p1, clA.p2)).toBeCloseTo(68.649178, 3);

    // Nearly parallel (0.0011°): no NaN, no huge cancellation error
    const n1 = addLine(doc, 'n1', 500, 500, 600, 500);
    const n2 = addLine(doc, 'n2', 500, 540, 600, 540.002);
    const clN = createCenterLineBetweenLines(n1, n2, doc);
    expect(Number.isFinite(clN.p1.x) && Number.isFinite(clN.p2.y)).toBe(true);
    expect(lineAngleDeg(clN)).toBeCloseTo(0.000573, 4);
    expect(dist(clN.p1, clN.p2)).toBeCloseTo(107.0, 2);
  });

  it('handles crossing lines based on pick quadrant and T-junction / opposite-sign endpoints', () => {
    const doc = makeDoc('mm');
    const c1 = addLine(doc, 'c1', 100, 400, 200, 400);
    const c2 = addLine(doc, 'c2', 130, 360, 180, 460);

    // Pick Q1 via interactive commandRunner
    let st = startCommand('CENTERLINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 180, y: 400 }, doc, 5).nextState!;
    const rQ1 = handleCommandPoint(st, { x: 170, y: 440 }, doc, 5);
    const clQ1 = rQ1.docPatch!(doc).entities.at(-1) as LineEntity;
    expect(lineAngleDeg(clQ1)).toBeCloseTo(31.7175, 3);
    expect(dist(clQ1.p1, clQ1.p2)).toBeCloseTo(95.900238, 3);

    // Pick Q2 (obtuse quadrant)
    st = startCommand('CENTERLINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 110, y: 400 }, doc, 5).nextState!;
    const rQ2 = handleCommandPoint(st, { x: 170, y: 440 }, doc, 5);
    const clQ2 = rQ2.docPatch!(doc).entities.at(-1) as LineEntity;
    expect(lineAngleDeg(clQ2)).toBeCloseTo(121.7175, 3);
    expect(dist(clQ2.p1, clQ2.p2)).toBeCloseTo(61.943368, 3);

    // Opposite-sign endpoint pair where tA1 + tB1 == 0 (must clamp at intersection, never NaN)
    const e1 = addLine(doc, 'e1', 20, 0, 100, 0);
    const e2 = addLine(doc, 'e2', 0, -20, 0, 100);
    const clE = createCenterLineBetweenLines(e1, e2, doc);
    expect(lineAngleDeg(clE)).toBeCloseTo(45, 4);
    expect(clE.p1.x).toBeCloseTo(-2.474874, 4);
    expect(clE.p2.x).toBeCloseTo(52.474874, 4);
    expect(dist(clE.p1, clE.p2)).toBeCloseTo(77.710678, 4);
  });

  it('scales extension by drawing units (mm, cm, in) and keeps CENTERMARK proportional in inches', () => {
    const docMm = makeDoc('mm');
    const mmCl = createCenterLineBetweenLines(
      addLine(docMm, 'm1', 0, 0, 100, 0),
      addLine(docMm, 'm2', 0, 40, 100, 40),
      docMm,
    );
    expect(mmCl.p1.x).toBeCloseTo(-3.5, 4);
    expect(mmCl.p2.x).toBeCloseTo(103.5, 4);
    expect(dist(mmCl.p1, mmCl.p2)).toBeCloseTo(107.0, 4);

    const docCm = makeDoc('cm');
    const cmCl = createCenterLineBetweenLines(
      addLine(docCm, 'c1', 0, 0, 10, 0),
      addLine(docCm, 'c2', 0, 4, 10, 4),
      docCm,
    );
    expect(cmCl.p1.x).toBeCloseTo(-0.35, 4);
    expect(cmCl.p2.x).toBeCloseTo(10.35, 4);
    expect(dist(cmCl.p1, cmCl.p2)).toBeCloseTo(10.7, 4);

    const docIn = makeDoc('in');
    const inCl = createCenterLineBetweenLines(
      addLine(docIn, 'i1', 0, 0, 1, 0),
      addLine(docIn, 'i2', 0, 0.5, 1, 0.5),
      docIn,
    );
    expect(inCl.p1.x).toBeCloseTo(-0.12, 4);
    expect(inCl.p2.x).toBeCloseTo(1.12, 4);
    expect(dist(inCl.p1, inCl.p2)).toBeCloseTo(1.24, 4);

    const marksIn = createCenterMark(
      { ...makeBaseProps(docIn), id: 'circ1', type: 'circle', center: { x: 0, y: 0 }, radius: 0.5 },
      docIn,
    );
    expect(dist(marksIn[0].p1, marksIn[0].p2)).toBeCloseTo(1.18, 4);
  });

  it('supports straight polyline segments and lines inside blocks, rejects arcs, and survives DXF/DWG roundtrip', async () => {
    const doc = makeDoc('mm');
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'pl1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 200, y: 600 },
        { x: 300, y: 600 },
        { x: 300, y: 640 },
        { x: 200, y: 640 },
      ],
    };
    doc.entities.push(rect);

    let st = startCommand('CENTERLINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 250, y: 600 }, doc, 5).nextState!;
    expect(st.step).toBe(1);
    const rPl = handleCommandPoint(st, { x: 250, y: 640 }, doc, 5);
    expect(rPl.docPatch).toBeDefined();
    const docAfterPl = rPl.docPatch!(doc);
    const clPl = docAfterPl.entities.at(-1) as LineEntity;
    expect(clPl.type).toBe('line');
    expect(clPl.p1.x).toBeCloseTo(196.5, 4);
    expect(clPl.p2.x).toBeCloseTo(303.5, 4);
    expect(clPl.p1.y).toBeCloseTo(620, 4);

    // Block containing two parallel lines
    docAfterPl.blocks['PAIR'] = {
      name: 'PAIR',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(docAfterPl), id: 'bl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...makeBaseProps(docAfterPl), id: 'bl2', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
      ],
    };
    docAfterPl.entities.push({
      ...makeBaseProps(docAfterPl),
      id: 'ins1',
      type: 'insert',
      blockName: 'PAIR',
      position: { x: 0, y: 900 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    st = startCommand('CENTERLINE', docAfterPl, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 50, y: 900 }, docAfterPl, 5).nextState!;
    expect(st.step).toBe(1);
    const rBlk = handleCommandPoint(st, { x: 50, y: 940 }, docAfterPl, 5);
    expect(rBlk.docPatch).toBeDefined();
    const docAfterBlk = rBlk.docPatch!(docAfterPl);
    const clBlk = docAfterBlk.entities.at(-1) as LineEntity;
    expect(clBlk.p1.x).toBeCloseTo(-3.5, 4);
    expect(clBlk.p2.x).toBeCloseTo(103.5, 4);
    expect(clBlk.p1.y).toBeCloseTo(920, 4);

    // Arc is rejected cleanly (matching AutoCAD LT)
    docAfterBlk.entities.push({
      ...makeBaseProps(docAfterBlk),
      id: 'arc1',
      type: 'arc',
      center: { x: 400, y: 620 },
      radius: 20,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
      clockwise: false,
    });
    st = startCommand('CENTERLINE', docAfterBlk, new Set()).nextState!;
    const rArc = handleCommandPoint(st, { x: 420, y: 620 }, docAfterBlk, 5);
    expect(rArc.nextState?.step).toBe(0);
    expect(rArc.docPatch).toBeUndefined();

    // DXF & DWG roundtrip preserves centerline coordinates & linetype
    const dxf = writeDxf(docAfterBlk);
    const parsedDxf = parseDxf(dxf);
    const dxfCls = parsedDxf.entities.filter(
      (e): e is LineEntity => e.type === 'line' && e.linetype === 'CENTER',
    );
    expect(dxfCls.length).toBe(2);
    expect(dxfCls.some((l) => Math.abs(l.p1.x - 196.5) < 1e-3 && Math.abs(l.p2.x - 303.5) < 1e-3)).toBe(true);

    const dwgBytes = writeDwgR2000(docAfterBlk);
    const parsedDwg = (await parseDwg(dwgBytes)).doc;
    const dwgCls = parsedDwg.entities.filter(
      (e): e is LineEntity => e.type === 'line' && e.linetype === 'CENTER',
    );
    expect(dwgCls.length).toBe(2);
    expect(dwgCls.some((l) => Math.abs(l.p1.x - 196.5) < 1e-3 && Math.abs(l.p2.x - 303.5) < 1e-3)).toBe(true);
  });
});

describe('K2: DIVIDE and MEASURE on closed polylines and circles (points and blocks)', () => {
  const makeStadium = (doc: CadDocument, scale = 1): PolylineEntity => ({
    ...makeBaseProps(doc),
    id: 'stad1',
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 100 * scale, y: 0 },
      { x: 200 * scale, y: 0, bulge: 1 },
      { x: 200 * scale, y: 40 * scale },
      { x: 100 * scale, y: 40 * scale, bulge: 1 },
    ],
  });

  it('DIVIDE on closed arc-polyline places N points starting at vertex 0 (and N-1 on open polyline)', () => {
    const doc = makeDoc('mm');
    const stadium = makeStadium(doc);
    const pts = divideOrMeasureEntity(stadium, 'divide', 4, '0');
    expect(pts).toHaveLength(4);
    expect(pts[0].position.x).toBeCloseTo(100, 4);
    expect(pts[0].position.y).toBeCloseTo(0, 4);
    // Perimeter = 200 + 40*pi = 325.6637 -> quarter = 81.4159265
    expect(pts[1].position.x).toBeCloseTo(181.4159, 3);
    expect(pts[1].position.y).toBeCloseTo(0, 4);
    expect(pts[2].position.x).toBeCloseTo(200, 4);
    expect(pts[2].position.y).toBeCloseTo(40, 4);
    expect(pts[3].position.x).toBeCloseTo(118.5841, 3);
    expect(pts[3].position.y).toBeCloseTo(40, 4);

    // Closed rectangle matches AutoCAD LT exact coordinates
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'rect1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 40 },
        { x: 0, y: 40 },
      ],
    };
    const rPts = divideOrMeasureEntity(rect, 'divide', 4, '0');
    expect(rPts).toHaveLength(4);
    expect(rPts.map((p) => [Math.round(p.position.x), Math.round(p.position.y)])).toEqual([
      [0, 0],
      [70, 0],
      [100, 40],
      [30, 40],
    ]);

    // Open polyline still places N - 1 interior points
    const openPl: PolylineEntity = { ...rect, id: 'open1', closed: false };
    expect(divideOrMeasureEntity(openPl, 'divide', 4, '0')).toHaveLength(3);
  });

  it('DIVIDE with Block option places N blocks on closed polylines and circles starting at start point', () => {
    const doc = makeDoc('mm');
    doc.blocks['PIN'] = {
      name: 'PIN',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'p1', type: 'line', p1: { x: 0, y: -2 }, p2: { x: 0, y: 2 } }],
    };

    const stadium = makeStadium(doc);
    const polyBlocks = divideOrMeasureWithBlock(doc, stadium, 'divide', 4, 'PIN', true);
    expect(polyBlocks).toHaveLength(4);
    expect(polyBlocks[0].position.x).toBeCloseTo(100, 4);
    expect(polyBlocks[0].position.y).toBeCloseTo(0, 4);
    expect(polyBlocks[0].rotation).toBeCloseTo(0, 4);
    expect(polyBlocks[1].position.x).toBeCloseTo(181.4159, 3);
    expect(polyBlocks[2].position.x).toBeCloseTo(200, 4);
    expect(polyBlocks[2].position.y).toBeCloseTo(40, 4);

    // Circle: N=4 blocks at 0°, 90°, 180°, 270° with exact tangent alignment
    const circle: CircleEntity = {
      ...makeBaseProps(doc),
      id: 'c1',
      type: 'circle',
      center: { x: 0, y: 50 },
      radius: 30,
    };
    const circBlocks = divideOrMeasureWithBlock(doc, circle, 'divide', 4, 'PIN', true);
    expect(circBlocks).toHaveLength(4);
    expect(circBlocks[0].position.x).toBeCloseTo(30, 4);
    expect(circBlocks[0].position.y).toBeCloseTo(50, 4);
    expect(circBlocks[0].rotation).toBeCloseTo(Math.PI / 2, 4);
    expect(circBlocks[1].position.x).toBeCloseTo(0, 4);
    expect(circBlocks[1].position.y).toBeCloseTo(80, 4);
  });

  it('MEASURE on closed polylines and circles matches AutoCAD LT (exact divisor and remainder)', () => {
    const doc = makeDoc('mm');
    doc.blocks['PIN'] = {
      name: 'PIN',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'p1', type: 'line', p1: { x: 0, y: -2 }, p2: { x: 0, y: 2 } }],
    };

    // Closed rectangle perimeter 280, MEASURE 70 -> 4 points at 70, 140, 210, 280 (=start)
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'r1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 200, y: 0 },
        { x: 300, y: 0 },
        { x: 300, y: 40 },
        { x: 200, y: 40 },
      ],
    };
    const mRectPts = divideOrMeasureEntity(rect, 'measure', 70, '0');
    expect(mRectPts).toHaveLength(4);
    expect(mRectPts.map((p) => [Math.round(p.position.x), Math.round(p.position.y)])).toEqual([
      [270, 0],
      [300, 40],
      [230, 40],
      [200, 0],
    ]);
    const mRectBlks = divideOrMeasureWithBlock(doc, rect, 'measure', 70, 'PIN', true);
    expect(mRectBlks).toHaveLength(4);

    // Circle R=30 (C=188.4956), MEASURE 50 -> 3 points at d=50, 100, 150 (NOT d=0, 50, 100!)
    const circle: CircleEntity = {
      ...makeBaseProps(doc),
      id: 'c2',
      type: 'circle',
      center: { x: 400, y: 1000 },
      radius: 30,
    };
    const mCircPts = divideOrMeasureEntity(circle, 'measure', 50, '0');
    expect(mCircPts).toHaveLength(3);
    expect(mCircPts[0].position.x).toBeCloseTo(397.1283, 3);
    expect(mCircPts[0].position.y).toBeCloseTo(1029.8622, 3);
    expect(mCircPts[2].position.x).toBeCloseTo(408.5099, 3);
    expect(mCircPts[2].position.y).toBeCloseTo(971.2323, 3);

    const mCircBlks = divideOrMeasureWithBlock(doc, circle, 'measure', 50, 'PIN', true);
    expect(mCircBlks).toHaveLength(3);
    expect(mCircBlks[0].position.x).toBeCloseTo(397.1283, 3);
    expect(mCircBlks[0].position.y).toBeCloseTo(1029.8622, 3);
  });

  it('DIVIDE on closed polyline works in cm and inches and survives DXF/DWG roundtrip', async () => {
    for (const unit of ['cm', 'in'] as const) {
      const doc = makeDoc(unit);
      const scale = unit === 'cm' ? 0.1 : 0.04;
      const stadium = makeStadium(doc, scale);
      const pts = divideOrMeasureEntity(stadium, 'divide', 4, '0');
      expect(pts).toHaveLength(4);
      expect(pts[0].position.x).toBeCloseTo(100 * scale, 4);
      expect(pts[0].position.y).toBeCloseTo(0, 4);

      doc.entities.push(stadium, ...pts);
      const parsedDxf = parseDxf(writeDxf(doc));
      const dxfPts = parsedDxf.entities.filter((e): e is PointEntity => e.type === 'point');
      expect(dxfPts).toHaveLength(4);

      const parsedDwg = (await parseDwg(writeDwgR2000(doc))).doc;
      const dwgPts = parsedDwg.entities.filter((e): e is PointEntity => e.type === 'point');
      expect(dwgPts).toHaveLength(4);
      expect(dwgPts.some((p) => Math.abs(p.position.x - 100 * scale) < 1e-3 && Math.abs(p.position.y) < 1e-3)).toBe(true);
    }
  });
});

describe('K3: UNION, SUBTRACT, and INTERSECT arc polyline tessellation precision', () => {
  function runBool(
    cmd: 'UNION' | 'SUBTRACT' | 'INTERSECT',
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

  function maxChordErrorOnArc(
    loop: readonly { x: number; y: number }[],
    center: { x: number; y: number },
    radius: number,
    predicate: (mid: { x: number; y: number }) => boolean,
  ): { segCount: number; maxErr: number } {
    let segCount = 0;
    let maxErr = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (!predicate(mid)) continue;
      segCount++;
      const err = Math.abs(dist(mid, center) - radius);
      if (err > maxErr) maxErr = err;
    }
    return { segCount, maxErr };
  }

  function twoCrossingStadiums(doc: CadDocument, scale = 1): [PolylineEntity, PolylineEntity] {
    const s = scale;
    const h: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'stH',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 1000 * s, y: 0, bulge: 1 },
        { x: 1000 * s, y: 400 * s },
        { x: 0, y: 400 * s, bulge: 1 },
      ],
    };
    const v: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'stV',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 300 * s, y: -300 * s, bulge: 1 },
        { x: 700 * s, y: -300 * s },
        { x: 700 * s, y: 700 * s, bulge: 1 },
        { x: 300 * s, y: 700 * s },
      ],
    };
    doc.entities.push(h, v);
    return [h, v];
  }

  it('UNION and SUBTRACT of R=200 mm arc polylines keep radial chord error <= 0.005 mm and >= circle fineness', () => {
    const doc = makeDoc('mm');
    twoCrossingStadiums(doc, 1);

    const t0 = cpuNow();
    const { region: uReg } = runBool('UNION', doc, ['stH', 'stV']);
    const elapsedMs = cpuNow() - t0;

    const exactUnionArea = 2 * (1000 * 400 + Math.PI * 200 * 200) - 400 * 400; // 891327.4123 mm²
    const polyUnionArea = Math.abs(polygonSignedArea(uReg.loops[0]));
    expect(Math.abs(polyUnionArea - exactUnionArea)).toBeLessThan(10); // was -407 mm²!

    const rightArc = maxChordErrorOnArc(
      uReg.loops[0],
      { x: 1000, y: 200 },
      200,
      (m) => m.x > 1001,
    );
    expect(rightArc.segCount).toBeGreaterThanOrEqual(128); // was 30!
    expect(rightArc.maxErr).toBeLessThanOrEqual(0.0055); // was 0.2409 mm!
    expect(uReg.loops[0].length).toBeLessThanOrEqual(1500);
    expect(elapsedMs).toBeLessThan(1000);

    // SUBTRACT of same two stadiums
    const docSub = makeDoc('mm');
    twoCrossingStadiums(docSub, 1);
    const { region: sReg } = runBool('SUBTRACT', docSub, ['stH', 'stV']);
    const exactSubArea = 1000 * 400 + Math.PI * 200 * 200 - 400 * 400; // 365663.7061 mm²
    const polySubArea = sReg.loops.reduce((sum, l) => sum + polygonSignedArea(l), 0);
    expect(Math.abs(Math.abs(polySubArea) - exactSubArea)).toBeLessThan(10);
    const subRightArc = sReg.loops
      .map((l) => maxChordErrorOnArc(l, { x: 1000, y: 200 }, 200, (m) => m.x > 1001))
      .find((r) => r.segCount > 0)!;
    expect(subRightArc.segCount).toBeGreaterThanOrEqual(128);
    expect(subRightArc.maxErr).toBeLessThanOrEqual(0.0055);
  });

  it('INTERSECT with 2-vertex closed arc polyline keeps fine arcs and survives DXF/DWG roundtrip', async () => {
    const doc = makeDoc('mm');
    const twoVertCircle: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'arc2',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 200, bulge: 1 },
        { x: 400, y: 200, bulge: 1 },
      ],
    };
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'box',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 200, y: -50 },
        { x: 450, y: -50 },
        { x: 450, y: 450 },
        { x: 200, y: 450 },
      ],
    };
    doc.entities.push(twoVertCircle, rect);

    const { doc: resDoc, region } = runBool('INTERSECT', doc, ['arc2', 'box']);
    const exactHalfCircleArea = 0.5 * Math.PI * 200 * 200; // 62831.8531 mm²
    expect(Math.abs(Math.abs(polygonSignedArea(region.loops[0])) - exactHalfCircleArea)).toBeLessThan(5);
    const arcCheck = maxChordErrorOnArc(region.loops[0], { x: 200, y: 200 }, 200, (m) => m.x > 201);
    expect(arcCheck.segCount).toBeGreaterThanOrEqual(128);
    expect(arcCheck.maxErr).toBeLessThanOrEqual(0.0055);

    // DXF roundtrip
    const dxfDoc = parseDxf(writeDxf(resDoc));
    const dxfReg = dxfDoc.entities.find((e): e is RegionEntity => e.type === 'region')!;
    expect(dxfReg).toBeDefined();
    const dxfArc = maxChordErrorOnArc(dxfReg.loops[0], { x: 200, y: 200 }, 200, (m) => m.x > 201);
    expect(dxfArc.maxErr).toBeLessThanOrEqual(0.0055);

    // DWG roundtrip (R2000 exports region outline as closed LWPOLYLINE)
    const dwgDoc = (await parseDwg(writeDwgR2000(resDoc))).doc;
    const dwgOutline = dwgDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(dwgOutline).toBeDefined();
    const dwgArc = maxChordErrorOnArc(dwgOutline.vertices, { x: 200, y: 200 }, 200, (m) => m.x > 201);
    expect(dwgArc.maxErr).toBeLessThanOrEqual(0.0055);
  });

  it('maintains 0.005 mm physical sagitta tolerance in cm and inch drawings and caps huge radii', () => {
    // cm: R = 20 cm (= 200 mm) -> max radial error <= 0.00055 cm
    const docCm = makeDoc('cm');
    twoCrossingStadiums(docCm, 0.1);
    const { region: cmReg } = runBool('UNION', docCm, ['stH', 'stV']);
    const cmArc = maxChordErrorOnArc(cmReg.loops[0], { x: 100, y: 20 }, 20, (m) => m.x > 100.1);
    expect(cmArc.segCount).toBeGreaterThanOrEqual(128);
    expect(cmArc.maxErr).toBeLessThanOrEqual(0.00055);

    // inches: R = 8 in (= 203.2 mm) -> max radial error <= 0.00022 in
    const docIn = makeDoc('in');
    twoCrossingStadiums(docIn, 0.04);
    const { region: inReg } = runBool('UNION', docIn, ['stH', 'stV']);
    const inArc = maxChordErrorOnArc(inReg.loops[0], { x: 40, y: 8 }, 8, (m) => m.x > 40.05);
    expect(inArc.segCount).toBeGreaterThanOrEqual(128);
    expect(inArc.maxErr).toBeLessThanOrEqual(0.00022);

    // Huge radius R = 5000 mm: capped so vertex count stays bounded and fast
    const docHuge = makeDoc('mm');
    twoCrossingStadiums(docHuge, 25);
    const t0 = cpuNow();
    const { region: hugeReg } = runBool('UNION', docHuge, ['stH', 'stV']);
    expect(cpuNow() - t0).toBeLessThan(1500);
    expect(hugeReg.loops[0].length).toBeLessThanOrEqual(2200);
  });
});
