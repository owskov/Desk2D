import { describe, expect, it } from 'vitest';
import {
  arcSweepCCW,
  dist,
  normalizeAngle,
  pointOnEllipse,
  TWO_PI,
  type Point2D,
} from '@geom/index';
import {
  createBlankDocument,
  makeBaseProps,
  mirrorEntity,
  powerTrimAlongStroke,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type EllipseEntity,
  type LineEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';

function makeStyledDoc(entities: CadEntity[], units: CadUnit = 'mm'): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  doc.layers.push({
    name: 'CUT_ELLIPSE',
    color: '#ff5500',
    linetype: 'DASHED',
    lineweight: 0.5,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
  });
  doc.entities = entities;
  return doc;
}

function styledEllipse(
  doc: CadDocument,
  id: string,
  center: Point2D,
  rx: number,
  ry: number,
  rotation = 0,
  angles?: { startAngle: number; endAngle: number },
): EllipseEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'ellipse',
    layer: 'CUT_ELLIPSE',
    color: '#ff5500',
    colorAci: 30,
    colorTrueColor: true,
    linetype: 'DASHED',
    linetypeName: 'DASHED_CUSTOM',
    lineweight: 0.5,
    ltscale: 2,
    transparency: 0.25,
    plotStyleName: 'StyleA',
    center,
    rx,
    ry,
    rotation,
    ...(angles ? { startAngle: angles.startAngle, endAngle: angles.endAngle } : {}),
  };
}

function lineEnt(doc: CadDocument, id: string, p1: Point2D, p2: Point2D): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1, p2 };
}

function expectAngleClose(actual: number | undefined, expected: number, tol = 1e-3): void {
  expect(actual).toBeDefined();
  const a = normalizeAngle(actual!);
  const e = normalizeAngle(expected);
  const diff = Math.min(Math.abs(a - e), TWO_PI - Math.abs(a - e));
  expect(diff).toBeLessThan(tol);
}

describe('Point 1: TRIM on ellipse and ellipse arc', () => {
  it('trims a full ellipse via TRIM command and preserves exact geometry, style, and undo', () => {
    const doc = makeStyledDoc([]);
    const el = styledEllipse(doc, 'el1', { x: 0, y: 0 }, 50, 25, 0);
    const cutter = lineEnt(doc, 'c1', { x: 0, y: -40 }, { x: 0, y: 40 });
    doc.entities = [el, cutter];

    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 50, y: 0 }, doc, 3);
    expect(res.docPatch).toBeDefined();
    expect(res.pushUndo).toBe(true);
    expect(res.logs).toEqual(['TRIM: Trimmed object.']);

    const next = res.docPatch!(doc);
    const trimmed = next.entities.find((e) => e.id === 'el1') as EllipseEntity;
    expect(trimmed).toBeDefined();
    expect(trimmed.type).toBe('ellipse');
    expect(trimmed.center).toEqual({ x: 0, y: 0 });
    expect(trimmed.rx).toBeCloseTo(50, 6);
    expect(trimmed.ry).toBeCloseTo(25, 6);
    expectAngleClose(trimmed.startAngle, Math.PI / 2);
    expectAngleClose(trimmed.endAngle, (3 * Math.PI) / 2);
    // Endpoints lie on the cutting line x = 0 at (0, 25) and (0, -25)
    const pStart = pointOnEllipse(trimmed, trimmed.startAngle!);
    const pEnd = pointOnEllipse(trimmed, trimmed.endAngle!);
    expect(dist(pStart, { x: 0, y: 25 })).toBeLessThan(1e-4);
    expect(dist(pEnd, { x: 0, y: -25 })).toBeLessThan(1e-4);
    // Full style metadata preserved
    expect(trimmed.layer).toBe('CUT_ELLIPSE');
    expect(trimmed.color).toBe('#ff5500');
    expect(trimmed.colorAci).toBe(30);
    expect(trimmed.colorTrueColor).toBe(true);
    expect(trimmed.linetype).toBe('DASHED');
    expect(trimmed.linetypeName).toBe('DASHED_CUSTOM');
    expect(trimmed.lineweight).toBe(0.5);
    expect(trimmed.ltscale).toBe(2);
    expect(trimmed.transparency).toBe(0.25);
    expect(trimmed.plotStyleName).toBe('StyleA');
  });

  it('trims an ellipse arc into one or two ellipse arcs with preserved style', () => {
    const doc = makeStyledDoc([]);
    const elArc = styledEllipse(doc, 'ea1', { x: 0, y: 0 }, 50, 25, 0, { startAngle: 0, endAngle: Math.PI });
    const cut1 = lineEnt(doc, 'c1', { x: -25, y: -40 }, { x: -25, y: 40 });
    const cut2 = lineEnt(doc, 'c2', { x: 25, y: -40 }, { x: 25, y: 40 });
    doc.entities = [elArc, cut1, cut2];

    // Click top middle (0, 25) -> split into 2 ellipse arcs: [0, pi/3] and [2pi/3, pi]
    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 0, y: 25 }, doc, 3);
    expect(res.docPatch).toBeDefined();
    const next = res.docPatch!(doc);
    const ellipses = next.entities.filter((e): e is EllipseEntity => e.type === 'ellipse');
    expect(ellipses).toHaveLength(2);
    const [right, left] = ellipses;
    expectAngleClose(right.startAngle, 0);
    expectAngleClose(right.endAngle, Math.PI / 3);
    expectAngleClose(left.startAngle, (2 * Math.PI) / 3);
    expectAngleClose(left.endAngle, Math.PI);
    // Check calculated endpoints: x = +/-25, y = 25 * sin(pi/3) = 21.650635
    expect(dist(pointOnEllipse(right, right.endAngle!), { x: 25, y: 25 * Math.sin(Math.PI / 3) })).toBeLessThan(1e-3);
    expect(dist(pointOnEllipse(left, left.startAngle!), { x: -25, y: 25 * Math.sin((2 * Math.PI) / 3) })).toBeLessThan(1e-3);
    for (const piece of ellipses) {
      expect(piece.layer).toBe('CUT_ELLIPSE');
      expect(piece.color).toBe('#ff5500');
      expect(piece.colorAci).toBe(30);
      expect(piece.linetype).toBe('DASHED');
    }
  });

  it('trims rotated and mirrored ellipses with exact calculated cut points', () => {
    const doc = makeStyledDoc([]);
    const rot = Math.PI / 6; // 30 deg
    const el = styledEllipse(doc, 'elr', { x: 10, y: 20 }, 60, 30, rot);
    // Cutter passes through center along the minor axis direction (angle = rot + pi/2)
    const dir = { x: Math.cos(rot + Math.PI / 2), y: Math.sin(rot + Math.PI / 2) };
    const cutter = lineEnt(
      doc,
      'cr',
      { x: 10 - dir.x * 50, y: 20 - dir.y * 50 },
      { x: 10 + dir.x * 50, y: 20 + dir.y * 50 },
    );
    doc.entities = [el, cutter];

    const clickPt = pointOnEllipse(el, 0); // +major axis tip
    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, clickPt, doc, 3);
    expect(res.docPatch).toBeDefined();
    const trimmed = res.docPatch!(doc).entities.find((e) => e.id === 'elr') as EllipseEntity;
    expectAngleClose(trimmed.startAngle, Math.PI / 2);
    expectAngleClose(trimmed.endAngle, (3 * Math.PI) / 2);
    expect(trimmed.rotation).toBeCloseTo(rot, 6);

    // Now mirror the original rotated ellipse across x = 0 and trim it too
    const mirrored = mirrorEntity(el, { x: 0, y: 0 }, { x: 0, y: 100 }) as EllipseEntity;
    mirrored.id = 'elm';
    const mCutter = mirrorEntity(cutter, { x: 0, y: 0 }, { x: 0, y: 100 }) as LineEntity;
    mCutter.id = 'cm';
    const docM = makeStyledDoc([mirrored, mCutter]);
    const stM = startCommand('TRIM', docM, new Set()).nextState!;
    const clickM = pointOnEllipse(mirrored, 0);
    const resM = handleCommandPoint(stM, clickM, docM, 3);
    expect(resM.docPatch).toBeDefined();
    const trimmedM = resM.docPatch!(docM).entities.find((e) => e.id === 'elm') as EllipseEntity;
    expect(arcSweepCCW(trimmedM.startAngle!, trimmedM.endAngle!)).toBeCloseTo(Math.PI, 3);
  });

  it('supports PowerTrim drag-trim on full ellipse and ellipse arc, while respecting FIX constraints', () => {
    const doc = makeStyledDoc([]);
    const el = styledEllipse(doc, 'elpt', { x: 0, y: 0 }, 50, 25, 0);
    const cutter = lineEnt(doc, 'c1', { x: 0, y: -40 }, { x: 0, y: 40 });
    doc.entities = [el, cutter];

    const ptRes = powerTrimAlongStroke(doc, [{ x: 35, y: -30 }, { x: 65, y: 30 }]);
    expect(ptRes.modifiedCount).toBe(1);
    const trimmed = ptRes.doc.entities.find((e) => e.id === 'elpt') as EllipseEntity;
    expectAngleClose(trimmed.startAngle, Math.PI / 2);
    expectAngleClose(trimmed.endAngle, (3 * Math.PI) / 2);

    // Drag-trim again across top-left of the ellipse arc with horizontal cutter y=0
    const doc2 = makeStyledDoc([trimmed, lineEnt(doc, 'ch', { x: -60, y: 0 }, { x: 60, y: 0 })]);
    const ptRes2 = powerTrimAlongStroke(doc2, [{ x: -45, y: 25 }, { x: -20, y: 5 }]);
    expect(ptRes2.modifiedCount).toBe(1);
    const trimmed2 = ptRes2.doc.entities.find((e) => e.id === 'elpt') as EllipseEntity;
    expectAngleClose(trimmed2.startAngle, Math.PI);
    expectAngleClose(trimmed2.endAngle, (3 * Math.PI) / 2);

    // Whole-entity FIX prevents PowerTrim drag-trim on ellipse
    const fixedDoc: CadDocument = {
      ...doc,
      constraints: [{ id: 'fix1', kind: 'fix', entityIds: ['elpt'] }],
    };
    const ptFixed = powerTrimAlongStroke(fixedDoc, [{ x: 35, y: -30 }, { x: 65, y: 30 }]);
    expect(ptFixed.modifiedCount).toBe(0);
  });

  it('respects parametric constraints on ellipses (rejects FIX, preserves concentric/center constraints)', () => {
    const doc = makeStyledDoc([]);
    const el = styledEllipse(doc, 'elc', { x: 0, y: 0 }, 50, 25, 0);
    const circ: CadEntity = { ...makeBaseProps(doc), id: 'cir1', type: 'circle', center: { x: 0, y: 0 }, radius: 10 };
    const cutter = lineEnt(doc, 'c1', { x: 0, y: -40 }, { x: 0, y: 40 });
    doc.entities = [el, circ, cutter];

    // FIX rejects TRIM
    const fixedDoc: CadDocument = { ...doc, constraints: [{ id: 'kfix', kind: 'fix', entityIds: ['elc'] }] };
    const stFix = startCommand('TRIM', fixedDoc, new Set()).nextState!;
    const resFix = handleCommandPoint(stFix, { x: 50, y: 0 }, fixedDoc, 3);
    expect(resFix.docPatch).toBeUndefined();
    expect(resFix.logs?.[0]).toContain('FIX');

    // Concentric constraint survives TRIM because center and id are preserved
    const concDoc: CadDocument = { ...doc, constraints: [{ id: 'kconc', kind: 'concentric', entityIds: ['elc', 'cir1'] }] };
    const stConc = startCommand('TRIM', concDoc, new Set()).nextState!;
    const resConc = handleCommandPoint(stConc, { x: 50, y: 0 }, concDoc, 3);
    expect(resConc.docPatch).toBeDefined();
    const afterConc = resConc.docPatch!(concDoc);
    expect(afterConc.constraints?.some((c) => c.id === 'kconc')).toBe(true);
    const elAfter = afterConc.entities.find((e) => e.id === 'elc') as EllipseEntity;
    expect(elAfter.center).toEqual({ x: 0, y: 0 });
    expectAngleClose(elAfter.startAngle, Math.PI / 2);
    expectAngleClose(elAfter.endAngle, (3 * Math.PI) / 2);
  });

  it('works across mm, cm, in, negative and large coordinates, and survives DXF/DWG round-trip', async () => {
    const cases: Array<{ units: CadUnit; cx: number; cy: number; rx: number; ry: number; rot: number }> = [
      { units: 'mm', cx: -250, cy: -180, rx: 50, ry: 25, rot: 0 },
      { units: 'cm', cx: 12.5, cy: -7.5, rx: 8, ry: 4, rot: Math.PI / 4 },
      { units: 'in', cx: -3.5, cy: 2.25, rx: 2, ry: 1, rot: 0 },
      { units: 'mm', cx: 1_000_000, cy: -500_000, rx: 120, ry: 60, rot: 0.3 },
    ];
    for (const tc of cases) {
      const doc = makeStyledDoc([], tc.units);
      const el = styledEllipse(doc, 'el', { x: tc.cx, y: tc.cy }, tc.rx, tc.ry, tc.rot);
      const ux = Math.cos(tc.rot + Math.PI / 2);
      const uy = Math.sin(tc.rot + Math.PI / 2);
      const cutter = lineEnt(
        doc,
        'cut',
        { x: tc.cx - ux * tc.rx * 2, y: tc.cy - uy * tc.rx * 2 },
        { x: tc.cx + ux * tc.rx * 2, y: tc.cy + uy * tc.rx * 2 },
      );
      doc.entities = [el, cutter];

      const st = startCommand('TRIM', doc, new Set()).nextState!;
      const res = handleCommandPoint(st, pointOnEllipse(el, 0), doc, tc.rx * 0.1);
      expect(res.docPatch).toBeDefined();
      const next = res.docPatch!(doc);
      const trimmed = next.entities.find((e) => e.id === 'el') as EllipseEntity;
      expectAngleClose(trimmed.startAngle, Math.PI / 2, 1e-2);
      expectAngleClose(trimmed.endAngle, (3 * Math.PI) / 2, 1e-2);

      // DXF round-trip
      const dxfDoc = parseDxf(writeDxf(next), `trim-${tc.units}.dxf`);
      const dxfEl = dxfDoc.entities.find((e): e is EllipseEntity => e.type === 'ellipse')!;
      expect(dxfEl).toBeDefined();
      expect(dist(dxfEl.center, { x: tc.cx, y: tc.cy })).toBeLessThan(1e-2);
      expect(dxfEl.rx).toBeCloseTo(tc.rx, 2);
      expect(dxfEl.ry).toBeCloseTo(tc.ry, 2);
      expect(arcSweepCCW(dxfEl.startAngle!, dxfEl.endAngle!)).toBeCloseTo(Math.PI, 2);
      expect(dxfEl.layer).toBe('CUT_ELLIPSE');
      expect(dxfEl.linetype).toBe('DASHED');

      // DWG round-trip (verify first & last cases to keep test fast while covering negative + large + rotated)
      if (tc.units === 'mm' || tc.units === 'in') {
        const dwgRes = await parseDwg(writeDwgR2000(next), `trim-${tc.units}.dwg`);
        const dwgEl = dwgRes.doc.entities.find((e): e is EllipseEntity => e.type === 'ellipse')!;
        expect(dwgEl).toBeDefined();
        expect(dist(dwgEl.center, { x: tc.cx, y: tc.cy })).toBeLessThan(1e-2);
        expect(dwgEl.rx).toBeCloseTo(tc.rx, 2);
        expect(dwgEl.ry).toBeCloseTo(tc.ry, 2);
        expect(arcSweepCCW(dwgEl.startAngle!, dwgEl.endAngle!)).toBeCloseTo(Math.PI, 2);
        expect(dwgEl.layer).toBe('CUT_ELLIPSE');
      }
    }
  });
});
