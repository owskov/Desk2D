import { describe, expect, it } from 'vitest';
import {
  arcEndpoints,
  arcMidpoint,
  arcSweepCCW,
  dist,
  midpoint,
  normalizeAngle,
  pointOnEllipse,
  TWO_PI,
  type Point2D,
} from '@geom/index';
import {
  breakEntityAtPoints,
  collectStretchPointsInBoxes,
  createBlankDocument,
  findStretchAffectedIds,
  makeBaseProps,
  mirrorEntity,
  powerTrimAlongStroke,
  rotateEntity,
  sampleSplineEntity,
  stretchEntity,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type EllipseEntity,
  type LineEntity,
  type SplineEntity,
} from '@core/index';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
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

function styledSpline(doc: CadDocument, id: string, points: Point2D[], closed: boolean): SplineEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'spline',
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
    points,
    closed,
    mode: 'fit',
    degree: 3,
  };
}

function splineApproxLength(sp: SplineEntity): number {
  const pts = sampleSplineEntity(sp, 24);
  let total = 0;
  const count = sp.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    total += dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return total;
}

describe('Point 2: BREAK on ellipse and spline (open and closed)', () => {
  it('breaks a full ellipse and an ellipse arc via BREAK command, preserving exact geometry and style', () => {
    const doc = makeStyledDoc([]);
    const fullEl = styledEllipse(doc, 'el-full', { x: 0, y: 0 }, 50, 25, 0);
    doc.entities = [fullEl];

    const st0 = startCommand('BREAK', doc, new Set()).nextState!;
    const r1 = handleCommandPoint(st0, { x: 50, y: 0 }, doc, 3);
    expect(r1.nextState?.step).toBe(1);
    expect(r1.nextState?.entityIds).toEqual(['el-full']);
    const r2 = handleCommandPoint(r1.nextState!, { x: 0, y: 25 }, doc, 3);
    expect(r2.docPatch).toBeDefined();
    expect(r2.pushUndo).toBe(true);
    const afterFull = r2.docPatch!(doc);
    expect(afterFull.entities).toHaveLength(1);
    const arcEl = afterFull.entities[0] as EllipseEntity;
    expect(arcEl.type).toBe('ellipse');
    expectAngleClose(arcEl.startAngle, Math.PI / 2);
    expectAngleClose(arcEl.endAngle, 0);
    expect(arcEl.layer).toBe('CUT_ELLIPSE');
    expect(arcEl.colorAci).toBe(30);
    expect(arcEl.colorTrueColor).toBe(true);
    expect(arcEl.linetypeName).toBe('DASHED_CUSTOM');
    expect(arcEl.plotStyleName).toBe('StyleA');

    // Now break the resulting open ellipse arc (sweep = 3pi/2 from pi/2 to 2pi) at pi and 3pi/2 -> 2 pieces
    const stArc0 = startCommand('BREAK', afterFull, new Set()).nextState!;
    const ra1 = handleCommandPoint(stArc0, pointOnEllipse(arcEl, Math.PI), afterFull, 3);
    expect(ra1.nextState?.step).toBe(1);
    const ra2 = handleCommandPoint(ra1.nextState!, pointOnEllipse(arcEl, (3 * Math.PI) / 2), afterFull, 3);
    expect(ra2.docPatch).toBeDefined();
    const afterArc = ra2.docPatch!(afterFull);
    expect(afterArc.entities).toHaveLength(2);
    const [pA, pB] = afterArc.entities as EllipseEntity[];
    expectAngleClose(pA.startAngle, Math.PI / 2);
    expectAngleClose(pA.endAngle, Math.PI);
    expectAngleClose(pB.startAngle, (3 * Math.PI) / 2);
    expectAngleClose(pB.endAngle, 0);
  });

  it('rejects single-point BREAK on full ellipse (including 0/2pi wrap) with honest message', () => {
    const doc = makeStyledDoc([]);
    const fullEl = styledEllipse(doc, 'el-wrap', { x: 0, y: 0 }, 50, 25, 0);
    doc.entities = [fullEl];

    // Points straddling angle 0 / 2pi by 1e-5 rad represent the same point
    const pAbove = pointOnEllipse(fullEl, 1e-5);
    const pBelow = pointOnEllipse(fullEl, TWO_PI - 1e-5);
    expect(breakEntityAtPoints(fullEl, pAbove, pBelow)).toBeNull();

    const st0 = startCommand('BREAK', doc, new Set()).nextState!;
    const r1 = handleCommandPoint(st0, { x: 50, y: 0 }, doc, 3);
    const r2 = handleCommandPoint(r1.nextState!, { x: 50, y: 0 }, doc, 3);
    expect(r2.docPatch).toBeUndefined();
    expect(r2.logs).toEqual(['BREAK: A closed circle or ellipse needs two different break points.']);
  });

  it('breaks open and closed splines via BREAK command (both two-point gap and single-point split)', () => {
    const doc = makeStyledDoc([]);
    const openSp = styledSpline(doc, 'sp-open', [{ x: 0, y: 0 }, { x: 50, y: 30 }, { x: 100, y: 0 }], false);
    const closedSp = styledSpline(
      doc,
      'sp-closed',
      [{ x: 0, y: 100 }, { x: 50, y: 150 }, { x: 100, y: 100 }, { x: 50, y: 50 }],
      true,
    );
    doc.entities = [openSp, closedSp];
    const openOrigLen = splineApproxLength(openSp);
    const closedOrigLen = splineApproxLength(closedSp);

    // Open spline two-point break
    const st0 = startCommand('BREAK', doc, new Set()).nextState!;
    const ro1 = handleCommandPoint(st0, { x: 25, y: 18 }, doc, 8);
    expect(ro1.nextState?.entityIds).toEqual(['sp-open']);
    const ro2 = handleCommandPoint(ro1.nextState!, { x: 75, y: 18 }, doc, 8);
    expect(ro2.docPatch).toBeDefined();
    const afterOpen = ro2.docPatch!(doc);
    const openPieces = afterOpen.entities.filter((e): e is SplineEntity => e.type === 'spline' && e.id !== 'sp-closed');
    expect(openPieces).toHaveLength(2);
    const [leftSp, rightSp] = openPieces;
    expect(dist(leftSp.points[0], { x: 0, y: 0 })).toBeLessThan(1e-3);
    expect(dist(rightSp.points[rightSp.points.length - 1], { x: 100, y: 0 })).toBeLessThan(1e-3);
    expect(splineApproxLength(leftSp) + splineApproxLength(rightSp)).toBeLessThan(openOrigLen - 30);
    expect(leftSp.layer).toBe('CUT_ELLIPSE');
    expect(leftSp.colorAci).toBe(30);
    expect(leftSp.linetypeName).toBe('DASHED_CUSTOM');

    // Open spline single-point split preserves total length
    const splitOpen = breakEntityAtPoints(openSp, { x: 50, y: 30 }, { x: 50, y: 30 }) as SplineEntity[];
    expect(splitOpen).toHaveLength(2);
    expect(splineApproxLength(splitOpen[0]) + splineApproxLength(splitOpen[1])).toBeCloseTo(openOrigLen, 0);

    // Closed spline two-point break -> 1 open spline shorter than original
    const stC0 = startCommand('BREAK', doc, new Set()).nextState!;
    const rc1 = handleCommandPoint(stC0, { x: 50, y: 150 }, doc, 8);
    expect(rc1.nextState?.entityIds).toEqual(['sp-closed']);
    const rc2 = handleCommandPoint(rc1.nextState!, { x: 100, y: 100 }, doc, 8);
    expect(rc2.docPatch).toBeDefined();
    const afterClosed = rc2.docPatch!(doc);
    const brokenClosed = afterClosed.entities.filter((e): e is SplineEntity => e.type === 'spline' && e.id !== 'sp-open');
    expect(brokenClosed).toHaveLength(1);
    expect(brokenClosed[0].closed).toBe(false);
    expect(splineApproxLength(brokenClosed[0])).toBeLessThan(closedOrigLen - 30);
    expect(brokenClosed[0].layer).toBe('CUT_ELLIPSE');
    expect(brokenClosed[0].colorAci).toBe(30);

    // Closed spline single-point break -> opens into 1 open spline with full length
    const opened = breakEntityAtPoints(closedSp, { x: 50, y: 150 }, { x: 50, y: 150 }) as SplineEntity[];
    expect(opened).toHaveLength(1);
    expect(opened[0].closed).toBe(false);
    expect(splineApproxLength(opened[0])).toBeCloseTo(closedOrigLen, 0);
  });

  it('breaks rotated, mirrored, negative/large coords across mm/cm/in and round-trips DXF/DWG', async () => {
    const cases: Array<{ units: CadUnit; ox: number; oy: number; scale: number }> = [
      { units: 'mm', ox: -300, oy: -200, scale: 1 },
      { units: 'cm', ox: 15, oy: -10, scale: 0.2 },
      { units: 'in', ox: -4, oy: 3, scale: 0.05 },
      { units: 'mm', ox: 1_000_000, oy: -400_000, scale: 2 },
    ];
    for (const tc of cases) {
      const doc = makeStyledDoc([], tc.units);
      const baseEl = styledEllipse(doc, 'el', { x: tc.ox, y: tc.oy }, 40 * tc.scale, 20 * tc.scale, Math.PI / 5);
      const rotEl = rotateEntity(baseEl, { x: tc.ox, y: tc.oy }, Math.PI / 6) as EllipseEntity;
      const mirSp = mirrorEntity(
        styledSpline(
          doc,
          'sp',
          [
            { x: tc.ox, y: tc.oy + 50 * tc.scale },
            { x: tc.ox + 40 * tc.scale, y: tc.oy + 80 * tc.scale },
            { x: tc.ox + 80 * tc.scale, y: tc.oy + 50 * tc.scale },
          ],
          false,
        ),
        { x: tc.ox, y: tc.oy },
        { x: tc.ox, y: tc.oy + 10 },
      ) as SplineEntity;
      doc.entities = [rotEl, mirSp];

      // Break ellipse
      const p1 = pointOnEllipse(rotEl, 0);
      const p2 = pointOnEllipse(rotEl, Math.PI / 2);
      const stE = startCommand('BREAK', doc, new Set()).nextState!;
      const re1 = handleCommandPoint(stE, p1, doc, 5 * tc.scale);
      const re2 = handleCommandPoint(re1.nextState!, p2, doc, 5 * tc.scale);
      const afterE = re2.docPatch!(doc);

      // Break mirrored spline
      const spMid1 = mirSp.points[0];
      const spMid2 = mirSp.points[1];
      const q1 = { x: (spMid1.x + spMid2.x) * 0.5, y: (spMid1.y + spMid2.y) * 0.5 };
      const q2 = { x: (spMid2.x + mirSp.points[2].x) * 0.5, y: (spMid2.y + mirSp.points[2].y) * 0.5 };
      const stS = startCommand('BREAK', afterE, new Set()).nextState!;
      const rs1 = handleCommandPoint(stS, q1, afterE, 10 * tc.scale);
      const rs2 = handleCommandPoint(rs1.nextState!, q2, afterE, 10 * tc.scale);
      const finalDoc = rs2.docPatch!(afterE);

      const dxfBack = parseDxf(writeDxf(finalDoc), `break-${tc.units}.dxf`);
      const dxfEl = dxfBack.entities.find((e): e is EllipseEntity => e.type === 'ellipse')!;
      const dxfSps = dxfBack.entities.filter((e): e is SplineEntity => e.type === 'spline');
      expect(dxfEl).toBeDefined();
      expect(arcSweepCCW(dxfEl.startAngle!, dxfEl.endAngle!)).toBeCloseTo((3 * Math.PI) / 2, 2);
      expect(dxfSps).toHaveLength(2);
      expect(dxfEl.layer).toBe('CUT_ELLIPSE');
      expect(dxfSps[0].layer).toBe('CUT_ELLIPSE');

      if (tc.units === 'mm' || tc.units === 'in') {
        const dwgBack = (await parseDwg(writeDwgR2000(finalDoc), `break-${tc.units}.dwg`)).doc;
        const dwgEl = dwgBack.entities.find((e): e is EllipseEntity => e.type === 'ellipse')!;
        // DWG R2000 exports splines as sampled polylines
        const dwgCurves = dwgBack.entities.filter((e) => e.type === 'spline' || e.type === 'polyline');
        expect(dwgEl).toBeDefined();
        expect(arcSweepCCW(dwgEl.startAngle!, dwgEl.endAngle!)).toBeCloseTo((3 * Math.PI) / 2, 2);
        expect(dwgCurves).toHaveLength(2);
        expect(dwgCurves[0].layer).toBe('CUT_ELLIPSE');
      }
    }
  });

  it('translates the new BREAK messages in every UI language', async () => {
    const langs = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    for (const msg of [
      'BREAK: Select a line, polyline, circle, arc, ellipse, or spline.',
      'BREAK: A closed circle or ellipse needs two different break points.',
    ]) {
      for (const lang of langs) {
        expect(commandHistoryLine(msg, lang), `${lang}: ${msg}`).not.toBe(msg);
      }
    }
  });
});

function styledArc(
  doc: CadDocument,
  id: string,
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise = false,
): ArcEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'arc',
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
    radius,
    startAngle,
    endAngle,
    clockwise,
  };
}

function arcSagitta(a: ArcEntity): number {
  const { start, end } = arcEndpoints(a);
  return dist(midpoint(start, end), arcMidpoint(a));
}

describe('Point 3: STRETCH on an arc with one endpoint in the window', () => {
  it('stretches one arc endpoint while preserving the fixed endpoint, sagitta (arc height), and style', () => {
    const doc = makeStyledDoc([]);
    // Semicircle (20,0) -> (10,10) -> (0,0), center (10,0), R=10, sagitta=10
    const arc = styledArc(doc, 'a1', { x: 10, y: 0 }, 10, 0, Math.PI, false);
    doc.entities = [arc];

    const box = { minX: 15, minY: -5, maxX: 25, maxY: 5 };
    expect(findStretchAffectedIds(doc, [box])).toEqual(['a1']);
    const markers: Point2D[] = [];
    collectStretchPointsInBoxes(arc, [box], markers);
    expect(markers).toHaveLength(1);
    expect(dist(markers[0], { x: 20, y: 0 })).toBeLessThan(1e-6);

    // Direct stretchEntity check
    const stretched = stretchEntity(arc, box, { x: 10, y: 0 });
    const ends = arcEndpoints(stretched);
    expect(dist(ends.start, { x: 30, y: 0 })).toBeLessThan(1e-4);
    expect(dist(ends.end, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(arcSagitta(stretched)).toBeCloseTo(10, 6);
    expect(stretched.center.x).toBeCloseTo(15, 6);
    expect(stretched.center.y).toBeCloseTo(-6.25, 6);
    expect(stretched.radius).toBeCloseTo(16.25, 6);
    expect(dist(arcMidpoint(stretched), { x: 15, y: 10 })).toBeLessThan(1e-4);
    expect(stretched.layer).toBe('CUT_ELLIPSE');
    expect(stretched.colorAci).toBe(30);
    expect(stretched.linetypeName).toBe('DASHED_CUSTOM');

    // STRETCH command end-to-end (1 undo step)
    const st0 = startCommand('STRETCH', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(st0, { x: 15, y: -5 }, doc, 1).nextState!;
    const s2 = handleCommandPoint(s1, { x: 25, y: 5 }, doc, 1).nextState!;
    const s3 = handleCommandPoint(s2, { x: 20, y: 0 }, doc, 1).nextState!;
    const res = handleCommandPoint(s3, { x: 30, y: 0 }, doc, 1);
    expect(res.pushUndo).toBe(true);
    const cmdArc = res.docPatch!(doc).entities[0] as ArcEntity;
    expect(dist(arcEndpoints(cmdArc).start, { x: 30, y: 0 })).toBeLessThan(1e-4);
    expect(dist(arcEndpoints(cmdArc).end, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(arcSagitta(cmdArc)).toBeCloseTo(10, 6);
  });

  it('handles rotated, mirrored (CW), >180deg major arcs, both-ends-in-box, and degenerate collapse', () => {
    const doc = makeStyledDoc([]);
    // Major arc 270 deg, R=10 -> sagitta = 10 * (1 + sqrt(2)/2)
    const major = styledArc(doc, 'amaj', { x: 0, y: 0 }, 10, 0, (3 * Math.PI) / 2, false);
    const origMajorH = arcSagitta(major);
    const majorEnds = arcEndpoints(major); // start=(10,0), end=(0,-10)
    const boxMaj = { minX: 8, minY: -2, maxX: 12, maxY: 2 };
    const stMaj = stretchEntity(major, boxMaj, { x: 6, y: 4 });
    expect(dist(arcEndpoints(stMaj).start, { x: 16, y: 4 })).toBeLessThan(1e-4);
    expect(dist(arcEndpoints(stMaj).end, majorEnds.end)).toBeLessThan(1e-4);
    expect(arcSagitta(stMaj)).toBeCloseTo(origMajorH, 5);

    // Rotated & mirrored arc (CW or flipped)
    const rot = rotateEntity(styledArc(doc, 'ar', { x: 10, y: 0 }, 10, 0, Math.PI, false), { x: 0, y: 0 }, Math.PI / 5) as ArcEntity;
    const mir = mirrorEntity(rot, { x: 0, y: 0 }, { x: 0, y: 10 }) as ArcEntity;
    const mirEnds = arcEndpoints(mir);
    const origMirH = arcSagitta(mir);
    const boxMir = { minX: mirEnds.end.x - 1, minY: mirEnds.end.y - 1, maxX: mirEnds.end.x + 1, maxY: mirEnds.end.y + 1 };
    const stMir = stretchEntity(mir, boxMir, { x: -4, y: 3 });
    expect(dist(arcEndpoints(stMir).start, mirEnds.start)).toBeLessThan(1e-4);
    expect(dist(arcEndpoints(stMir).end, { x: mirEnds.end.x - 4, y: mirEnds.end.y + 3 })).toBeLessThan(1e-4);
    expect(arcSagitta(stMir)).toBeCloseTo(origMirH, 5);

    // Both endpoints in box -> translates whole arc unchanged
    const semi = styledArc(doc, 'aboth', { x: 10, y: 0 }, 10, 0, Math.PI, false);
    const moved = stretchEntity(semi, { minX: -5, minY: -5, maxX: 25, maxY: 5 }, { x: 7, y: -3 });
    expect(dist(moved.center, { x: 17, y: -3 })).toBeLessThan(1e-6);
    expect(moved.radius).toBeCloseTo(10, 6);

    // Collapse onto fixed endpoint -> leaves arc intact (no NaN)
    const collapsed = stretchEntity(semi, { minX: 15, minY: -5, maxX: 25, maxY: 5 }, { x: -20, y: 0 });
    expect(Number.isFinite(collapsed.radius)).toBe(true);
    expect(collapsed.radius).toBeCloseTo(10, 6);
  });

  it('stretches arcs across mm, cm, in, negative and large coords and round-trips DXF/DWG', async () => {
    const cases: Array<{ units: CadUnit; ox: number; oy: number; r: number; dx: number }> = [
      { units: 'mm', ox: -200, oy: -150, r: 20, dx: 15 },
      { units: 'cm', ox: 12.5, oy: -8, r: 5, dx: 4 },
      { units: 'in', ox: -3, oy: 2, r: 1.5, dx: 1 },
      { units: 'mm', ox: 1_000_000, oy: -500_000, r: 50, dx: 30 },
    ];
    for (const tc of cases) {
      const doc = makeStyledDoc([], tc.units);
      const arc = styledArc(doc, 'a', { x: tc.ox + tc.r, y: tc.oy }, tc.r, 0, Math.PI, false);
      const rightX = tc.ox + 2 * tc.r;
      const box = { minX: rightX - tc.r * 0.3, minY: tc.oy - tc.r * 0.3, maxX: rightX + tc.r * 0.3, maxY: tc.oy + tc.r * 0.3 };
      const stretched = stretchEntity(arc, box, { x: tc.dx, y: 0 });
      const next: CadDocument = { ...doc, entities: [stretched] };

      expect(dist(arcEndpoints(stretched).start, { x: rightX + tc.dx, y: tc.oy })).toBeLessThan(1e-3);
      expect(dist(arcEndpoints(stretched).end, { x: tc.ox, y: tc.oy })).toBeLessThan(1e-3);
      expect(arcSagitta(stretched)).toBeCloseTo(tc.r, 4);

      const dxfArc = parseDxf(writeDxf(next), `stretch-${tc.units}.dxf`).entities.find((e): e is ArcEntity => e.type === 'arc')!;
      expect(dxfArc).toBeDefined();
      expect(arcSagitta(dxfArc)).toBeCloseTo(tc.r, 3);
      expect(dxfArc.layer).toBe('CUT_ELLIPSE');

      if (tc.units === 'mm' || tc.units === 'in') {
        const dwgArc = (await parseDwg(writeDwgR2000(next), `stretch-${tc.units}.dwg`)).doc.entities.find(
          (e): e is ArcEntity => e.type === 'arc',
        )!;
        expect(dwgArc).toBeDefined();
        expect(arcSagitta(dwgArc)).toBeCloseTo(tc.r, 3);
        expect(dwgArc.layer).toBe('CUT_ELLIPSE');
      }
    }
  });
});
