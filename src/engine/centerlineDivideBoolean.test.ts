import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createCenterLineBetweenLines,
  createCenterMark,
  makeBaseProps,
  type CadDocument,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { dist } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandPoint, startCommand } from './commandRunner';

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
