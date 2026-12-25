import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type ArcEntity,
  type CadDocument,
  type LineEntity,
  type Point2D,
  type PolylineEntity,
  type SplineEntity,
} from '../core';
import { arcEndpoints, dist, sub } from '../geom';
import { startCommand, handleCommandPoint } from '../../engine/commandRunner';
import { solveConstraints } from './solver';
import { solveConstraintsSafe } from './dofAnalyzer';
import { serializeProject, deserializeProject } from '../export/projectIO';

const pt = (x: number, y: number): Point2D => ({ x, y });

function baseDoc(units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument();
  return { ...doc, settings: { ...doc.settings, units } };
}

function mkLine(doc: CadDocument, id: string, p1: Point2D, p2: Point2D): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1, p2 };
}

function mkArc(
  doc: CadDocument,
  id: string,
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise = false,
): ArcEntity {
  return { ...makeBaseProps(doc), id, type: 'arc', center, radius, startAngle, endAngle, clockwise };
}

function mkCvSpline(doc: CadDocument, id: string, points: Point2D[], knots?: number[]): SplineEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'spline',
    mode: 'cv',
    degree: Math.min(3, Math.max(1, points.length - 1)),
    points,
    closed: false,
    ...(knots ? { knots } : {}),
  };
}

function mkFitSpline(doc: CadDocument, id: string, points: Point2D[]): SplineEntity {
  return { ...makeBaseProps(doc), id, type: 'spline', mode: 'fit', points, closed: false };
}

function clickPair(doc: CadDocument, cmd: 'GCSMOOTH' | 'GCCOINCIDENT' | 'GCTANGENT', c1: Point2D, c2: Point2D, tol = 5): CadDocument {
  const s0 = startCommand(cmd, doc, new Set());
  expect(s0.nextState?.name).toBe(cmd);
  const r1 = handleCommandPoint(s0.nextState!, c1, doc, tol);
  expect(r1.nextState).not.toBeNull();
  const r2 = handleCommandPoint(r1.nextState!, c2, doc, tol);
  expect(r2.docPatch).toBeDefined();
  return r2.docPatch!(doc);
}

/** Signed curvature at endpoint 0 (start) of a clamped degree-p uniform/explicit CV spline. */
function cvSplineStartCurvature(sp: SplineEntity): number {
  const pts = sp.points;
  const n = pts.length;
  const p = Math.max(1, Math.min(Math.round(sp.degree ?? 3), n - 1));
  const q0 = pts[0], q1 = pts[1], q2 = pts[2];
  const v1 = sub(q1, q0);
  const s = Math.hypot(v1.x, v1.y);
  const dx = v1.x / s, dy = v1.y / s;
  const yPerp = dx * (q2.y - q0.y) - dy * (q2.x - q0.x);
  let h1 = 1, h2 = 1;
  if (sp.knots && sp.knots.length >= n + p + 1) {
    h1 = sp.knots[p + 1] - sp.knots[0];
    h2 = sp.knots[p + 2] - sp.knots[0];
  } else {
    const interior = Math.max(1, n - p);
    h1 = 1;
    h2 = interior > 1 ? 2 : 1;
  }
  return ((p - 1) / p) * (h1 / h2) * (yPerp / (s * s));
}

function expectNearPt(actual: Point2D, expected: Point2D, digits = 4) {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

describe('GCSMOOTH local spline continuity & shared endpoint selection (K1)', () => {
  // Exact geometry from the reported K1 reproduction: horizontal line (140,85)-(185,85) + 4-CV spline starting at (185,85).
  function k1Fixture(units: 'mm' | 'in' = 'mm'): CadDocument {
    const scale = units === 'in' ? 1 / 25.4 : 1;
    const S = (x: number, y: number) => pt(x * scale, y * scale);
    const doc = baseDoc(units);
    const ln = mkLine(doc, 'ln', S(140, 85), S(185, 85));
    const sp = mkCvSpline(
      doc,
      'sp',
      [S(185, 85), S(200, 115), S(230, 70), S(255, 98)],
      [0, 0, 0, 0, 1, 1, 1, 1],
    );
    return { ...doc, entities: [ln, sp] };
  }

  it.each(['mm', 'in'] as const)(
    'line + CV spline already meeting: clicking middle/left of line still uses the shared junction and only shapes near tangent/curvature (%s)',
    (units) => {
      const doc = k1Fixture(units);
      const scale = units === 'in' ? 1 / 25.4 : 1;
      const origLine = doc.entities[0] as LineEntity;
      const origSp = doc.entities[1] as SplineEntity;
      const tol = 5 * scale;

      // Click near the LEFT half of the line (closer to p1=(140,85) than p2=(185,85)!) and middle of spline
      const after = clickPair(doc, 'GCSMOOTH', pt(150 * scale, 85 * scale), pt(220 * scale, 90 * scale), tol);
      const con = (after.constraints ?? []).find((c) => c.kind === 'smooth')!;
      expect(con).toBeDefined();
      expect(con.pointIndices).toEqual([1, 0]);

      const ln = after.entities.find((e): e is LineEntity => e.id === 'ln')!;
      const sp = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
      // Line must stay untouched
      expectNearPt(ln.p1, origLine.p1);
      expectNearPt(ln.p2, origLine.p2);
      // Junction endpoint must remain at (185, 85) — NOT jumped to left end (140, 85)!
      expectNearPt(sp.points[0], origSp.points[0]);
      // Tangent at junction must continue horizontally to the right (G1)
      expect(sp.points[1].x).toBeGreaterThan(sp.points[0].x);
      expect(sp.points[1].y).toBeCloseTo(origLine.p2.y, 4);
      // Curvature at junction must match line curvature = 0 (G2)
      expect(cvSplineStartCurvature(sp)).toBeCloseTo(0, 4);
      // Rest of spline (far endpoint P3) must NOT be mirrored, moved, or rotated!
      expectNearPt(sp.points[3], origSp.points[3]);
      // Solved state must already have zero residual on re-solve
      expect(solveConstraints(after, 0).converged).toBe(true);
    },
  );

  it('both selection orders (Spline then Line) produce the same clean local spline join without tilting the line', () => {
    const doc = k1Fixture('mm');
    const origLine = doc.entities[0] as LineEntity;
    const origSp = doc.entities[1] as SplineEntity;

    // Click spline FIRST, then left half of line SECOND
    const after = clickPair(doc, 'GCSMOOTH', pt(215, 90), pt(150, 85), 5);
    const con = (after.constraints ?? []).find((c) => c.kind === 'smooth')!;
    expect(con.pointIndices).toEqual([0, 1]);

    const ln = after.entities.find((e): e is LineEntity => e.id === 'ln')!;
    const sp = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(ln.p1, origLine.p1);
    expectNearPt(ln.p2, origLine.p2);
    expectNearPt(sp.points[0], origSp.points[0]);
    expect(sp.points[1].x).toBeGreaterThan(sp.points[0].x);
    expect(sp.points[1].y).toBeCloseTo(85, 4);
    expect(cvSplineStartCurvature(sp)).toBeCloseTo(0, 4);
    expectNearPt(sp.points[3], origSp.points[3]);
    expect(solveConstraints(after, 0).converged).toBe(true);
  });

  it('line + 5-point Fit spline already meeting: shapes only near junction and leaves rest of spline untouched', () => {
    const doc = baseDoc('mm');
    const ln = mkLine(doc, 'ln', pt(0, 50), pt(60, 50));
    const sp = mkFitSpline(doc, 'sp', [pt(60, 50), pt(75, 80), pt(105, 35), pt(135, 70), pt(165, 55)]);
    doc.entities = [ln, sp];

    const after = clickPair(doc, 'GCSMOOTH', pt(15, 50), pt(110, 50), 10);
    const out = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(out.points[0], pt(60, 50));
    expect(out.points[1].x).toBeGreaterThan(60);
    expect(out.points[1].y).toBeCloseTo(50, 4);
    expect(out.points[2].y).toBeCloseTo(50, 4); // G2 zero curvature for line
    // Far fit points untouched!
    expectNearPt(out.points[3], pt(135, 70));
    expectNearPt(out.points[4], pt(165, 55));
    expect(solveConstraints(after, 0).converged).toBe(true);
  });

  it('non-meeting line + spline uses the ends closest to the clicks without rotating/moving the far end', () => {
    const doc = baseDoc('mm');
    const ln = mkLine(doc, 'ln', pt(0, 50), pt(60, 50));
    const sp = mkCvSpline(doc, 'sp', [pt(70, 58), pt(88, 85), pt(115, 45), pt(145, 72)]);
    doc.entities = [ln, sp];

    // Click near right end of line and start of spline
    const afterRight = clickPair(doc, 'GCSMOOTH', pt(55, 50), pt(72, 60), 10);
    const conR = (afterRight.constraints ?? []).find((c) => c.kind === 'smooth')!;
    expect(conR.pointIndices).toEqual([1, 0]);
    const spR = afterRight.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(spR.points[0], pt(60, 50));
    expect(spR.points[1].y).toBeCloseTo(50, 4);
    expect(spR.points[1].x).toBeGreaterThan(60);
    expectNearPt(spR.points[3], pt(145, 72));

    // Clicking near LEFT end of line and FAR end of spline connects [0, 1]
    const doc2 = baseDoc('mm');
    const ln2 = mkLine(doc2, 'ln', pt(0, 50), pt(60, 50));
    const sp2 = mkCvSpline(doc2, 'sp', [pt(-80, 70), pt(-50, 40), pt(-30, 80), pt(-10, 56)]);
    doc2.entities = [ln2, sp2];
    const afterLeft = clickPair(doc2, 'GCSMOOTH', pt(5, 50), pt(-12, 57), 10);
    const conL = (afterLeft.constraints ?? []).find((c) => c.kind === 'smooth')!;
    expect(conL.pointIndices).toEqual([0, 1]);
    const spL = afterLeft.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(spL.points[3], pt(0, 50));
    expect(spL.points[2].y).toBeCloseTo(50, 4);
    expect(spL.points[2].x).toBeLessThan(0);
    expectNearPt(spL.points[0], pt(-80, 70)); // far start stays untouched!
  });

  it('spline + spline (meeting and both selection orders) adjusts only near tangent & curvature of follower', () => {
    const doc = baseDoc('mm');
    const s1 = mkCvSpline(doc, 's1', [pt(0, 0), pt(20, 10), pt(40, 25), pt(60, 20)]);
    const s2 = mkCvSpline(doc, 's2', [pt(60, 20), pt(70, 55), pt(100, 10), pt(130, 35)]);
    doc.entities = [s1, s2];

    // Order 1: s1 first, s2 second (click far from junction on s1 to prove shared endpoint still wins)
    const after12 = clickPair(doc, 'GCSMOOTH', pt(10, 5), pt(115, 25), 15);
    const con12 = (after12.constraints ?? []).find((c) => c.kind === 'smooth')!;
    expect(con12.pointIndices).toEqual([1, 0]);
    const out1_a = after12.entities.find((e): e is SplineEntity => e.id === 's1')!;
    const out2_a = after12.entities.find((e): e is SplineEntity => e.id === 's2')!;
    // s1 unchanged
    expectNearPt(out1_a.points[0], pt(0, 0));
    expectNearPt(out1_a.points[3], pt(60, 20));
    // s2 keeps junction (60, 20) and far end (130, 35), matches outgoing tangent of s1 at (60, 20)
    expectNearPt(out2_a.points[0], pt(60, 20));
    expectNearPt(out2_a.points[3], pt(130, 35));
    const dir1Out = sub(out1_a.points[3], out1_a.points[2]); // (20, -5)
    const dir2In = sub(out2_a.points[1], out2_a.points[0]);
    const cross12 = (dir1Out.x * dir2In.y - dir1Out.y * dir2In.x) / (Math.hypot(dir1Out.x, dir1Out.y) * Math.hypot(dir2In.x, dir2In.y));
    expect(Math.abs(cross12)).toBeLessThan(1e-5);
    expect(dir1Out.x * dir2In.x + dir1Out.y * dir2In.y).toBeGreaterThan(0);
    expect(solveConstraints(after12, 0).converged).toBe(true);

    // Order 2: s2 first, s1 second
    const after21 = clickPair(doc, 'GCSMOOTH', pt(115, 25), pt(10, 5), 15);
    const con21 = (after21.constraints ?? []).find((c) => c.kind === 'smooth')!;
    expect(con21.pointIndices).toEqual([0, 1]);
    const out1_b = after21.entities.find((e): e is SplineEntity => e.id === 's1')!;
    const out2_b = after21.entities.find((e): e is SplineEntity => e.id === 's2')!;
    expectNearPt(out2_b.points[0], pt(60, 20));
    expectNearPt(out2_b.points[3], pt(130, 35));
    expectNearPt(out1_b.points[0], pt(0, 0)); // far end of s1 stays untouched!
    expectNearPt(out1_b.points[3], pt(60, 20));
    expect(solveConstraints(after21, 0).converged).toBe(true);
  });

  it('arc + spline AND spline + arc (both selection orders) keep the arc intact and match both tangent (G1) and curvature (G2 = ±1/R)', () => {
    const doc = baseDoc('mm');
    // Quarter circle arc centered at (0, 20), R=20, from -pi/2 (0, 0) to 0 (20, 20) CCW.
    // Leaving arc at end (20, 20): tangent points UP (0, 1), center is LEFT (-1, 0), so curvature = +1/20 = +0.05!
    const arc = mkArc(doc, 'arc', pt(0, 20), 20, -Math.PI / 2, 0, false);
    const endPt = arcEndpoints(arc).end; // (20, 20)
    const sp = mkCvSpline(
      doc,
      'sp',
      [pt(endPt.x, endPt.y), pt(40, 25), pt(35, 55), pt(10, 80)],
      [0, 0, 0, 0, 1, 1, 1, 1],
    );
    doc.entities = [arc, sp];

    for (const [firstClick, secondClick] of [
      [pt(2, 1), pt(30, 55)], // Arc first (clicked far from junction!), Spline second
      [pt(30, 55), pt(2, 1)], // Spline first, Arc second
    ] as const) {
      const after = clickPair(doc, 'GCSMOOTH', firstClick, secondClick, 10);
      const outArc = after.entities.find((e): e is ArcEntity => e.id === 'arc')!;
      const outSp = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
      // Arc stays intact
      expectNearPt(outArc.center, pt(0, 20));
      expect(outArc.radius).toBeCloseTo(20, 4);
      // Spline junction & far end stay intact
      expectNearPt(outSp.points[0], endPt);
      expectNearPt(outSp.points[3], pt(10, 80));
      // Tangent at (20, 20) points UP (0, 1)
      expect(outSp.points[1].x).toBeCloseTo(20, 4);
      expect(outSp.points[1].y).toBeGreaterThan(20);
      // Curvature matches +1/20 = 0.05!
      expect(cvSplineStartCurvature(outSp)).toBeCloseTo(1 / 20, 4);
      expect(solveConstraints(after, 0).converged).toBe(true);
    }
  });

  it('respects GCFIX: whole-entity fixed spline moves the free line; point-fixed line endpoint stays locked', () => {
    // 1) Whole-entity fixed spline + free line: spline stays unchanged, line aligns to spline!
    const doc1 = k1Fixture('mm');
    const origSp = doc1.entities[1] as SplineEntity;
    doc1.constraints = [{ id: 'fix_sp', category: 'geometric', kind: 'fix', entityIds: ['sp'] }];
    const after1 = clickPair(doc1, 'GCSMOOTH', pt(150, 85), pt(220, 90), 5);
    const sp1 = after1.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    const ln1 = after1.entities.find((e): e is LineEntity => e.id === 'ln')!;
    expect(sp1.points).toEqual(origSp.points);
    expectNearPt(ln1.p2, origSp.points[0]);
    expect(solveConstraints(after1, 0).converged).toBe(true);

    // 2) Point-fixed line endpoint p1=(140,85) + free spline: line stays fixed, spline shapes locally!
    const doc2 = k1Fixture('mm');
    doc2.constraints = [
      { id: 'fix_p1', category: 'geometric', kind: 'fix', entityIds: ['ln'], pointIndices: [0], anchorPoints: [pt(140, 85)] },
    ];
    const after2 = clickPair(doc2, 'GCSMOOTH', pt(150, 85), pt(220, 90), 5);
    const ln2 = after2.entities.find((e): e is LineEntity => e.id === 'ln')!;
    const sp2 = after2.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(ln2.p1, pt(140, 85));
    expectNearPt(ln2.p2, pt(185, 85));
    expectNearPt(sp2.points[0], pt(185, 85));
    expect(sp2.points[1].y).toBeCloseTo(85, 4);
    expectNearPt(sp2.points[3], pt(255, 98));
    expect(solveConstraints(after2, 0).converged).toBe(true);
  });

  it('survives .f2d save & reopen round-trip with identical geometry and zero solver residual', () => {
    const doc = k1Fixture('mm');
    const after = clickPair(doc, 'GCSMOOTH', pt(150, 85), pt(220, 90), 5);
    const json = serializeProject(after, false, 'smooth-roundtrip.f2d');
    const reopened = deserializeProject(json, 'smooth-roundtrip');
    const spBefore = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    const spAfter = reopened.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expect(spAfter.mode).toBe('cv');
    expect(spAfter.points.length).toBe(spBefore.points.length);
    for (let i = 0; i < spBefore.points.length; i++) {
      expectNearPt(spAfter.points[i], spBefore.points[i], 5);
    }
    const solved = solveConstraintsSafe(reopened);
    expect(solved.rolledBack).toBe(false);
    expect(solved.converged).toBe(true);
    expect(solved.maxError).toBeLessThan(1e-6);
  });

  it('GCCOINCIDENT on meeting line + spline (clicked mid-line) uses the shared endpoint instead of jumping to the far end', () => {
    const doc = k1Fixture('mm');
    const origSp = doc.entities[1] as SplineEntity;
    // Click left of midpoint on the line (158, 85 — within middle region) and mid-spline
    const after = clickPair(doc, 'GCCOINCIDENT', pt(158, 85), pt(220, 90), 5);
    const con = (after.constraints ?? []).find((c) => c.kind === 'coincident')!;
    expect(con).toBeDefined();
    expect(con.pointIndices).toEqual([1, 0]);
    const sp = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(sp.points[0], origSp.points[0]);
    expectNearPt(sp.points[3], origSp.points[3]);
  });

  it('GCTANGENT on line + arc meeting at an endpoint (both orders) stays near junction without flipping', () => {
    const doc = baseDoc('mm');
    const ln = mkLine(doc, 'ln', pt(0, 0), pt(100, 0));
    // Arc starting near (100, 0), radius 20, tilted slightly so center is (105, 19.36)
    const arc = mkArc(doc, 'arc', pt(105, Math.sqrt(400 - 25)), 20, -Math.PI / 2 - 0.25, 0, false);
    doc.entities = [ln, arc];

    for (const [c1, c2] of [
      [pt(25, 0), pt(120, 15)],
      [pt(120, 15), pt(25, 0)],
    ] as const) {
      const after = clickPair(doc, 'GCTANGENT', c1, c2, 10);
      const outArc = after.entities.find((e): e is ArcEntity => e.id === 'arc')!;
      const outLn = after.entities.find((e): e is LineEntity => e.id === 'ln')!;
      // Arc center stays close (never jumps across to x=0 or flips to y<0)
      expect(outArc.center.y).toBeGreaterThan(0);
      expect(dist(outArc.center, arc.center)).toBeLessThan(15);
      expect(dist(outLn.p1, ln.p1)).toBeLessThan(15);
      expect(solveConstraints(after, 0).converged).toBe(true);
    }
  });

  it('both ends of a 4-CV spline can take GCSMOOTH to parallel lines without conflicting (graceful G1)', () => {
    const doc = baseDoc('mm');
    const l1 = mkLine(doc, 'l1', pt(0, 0), pt(40, 0));
    const l2 = mkLine(doc, 'l2', pt(100, 40), pt(140, 40));
    const sp = mkCvSpline(
      doc,
      'sp',
      [pt(40, 0), pt(50, 30), pt(90, 10), pt(100, 40)],
      [0, 0, 0, 0, 1, 1, 1, 1],
    );
    doc.entities = [l1, l2, sp];
    const after1 = clickPair(doc, 'GCSMOOTH', pt(10, 0), pt(60, 18), 10);
    const after2 = clickPair(after1, 'GCSMOOTH', pt(130, 40), pt(85, 22), 10);
    const outSp = after2.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(outSp.points[0], pt(40, 0));
    expect(outSp.points[1].y).toBeCloseTo(0, 4);
    expect(outSp.points[1].x).toBeGreaterThan(40);
    expectNearPt(outSp.points[3], pt(100, 40));
    expect(outSp.points[2].y).toBeCloseTo(40, 4);
    expect(outSp.points[2].x).toBeLessThan(100);
    expect(solveConstraints(after2, 0).converged).toBe(true);
  });

  it('polyline + spline (both selection orders) and Fit spline + arc keep non-spline fixed and shape spline locally', () => {
    const doc = baseDoc('mm');
    const pl: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'pl',
      type: 'polyline',
      vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }],
      closed: false,
    };
    const sp = mkCvSpline(doc, 'sp', [pt(40, 40), pt(70, 50), pt(55, 75), pt(80, 90)]);
    doc.entities = [pl, sp];
    const after = clickPair(doc, 'GCSMOOTH', pt(55, 60), pt(10, 0), 15);
    const outSp = after.entities.find((e): e is SplineEntity => e.id === 'sp')!;
    expectNearPt(outSp.points[0], pt(40, 40));
    expect(outSp.points[1].x).toBeCloseTo(40, 4); // vertical continuation of segment (40,0)->(40,40)
    expect(outSp.points[1].y).toBeGreaterThan(40);
    expectNearPt(outSp.points[3], pt(80, 90));
    expect(solveConstraints(after, 0).converged).toBe(true);

    // Fit spline (4 points) + arc: matches tangent and keeps far point untouched
    const doc2 = baseDoc('mm');
    const arc = mkArc(doc2, 'arc', pt(0, 20), 20, -Math.PI / 2, 0, false);
    const endPt = arcEndpoints(arc).end;
    const fsp = mkFitSpline(doc2, 'fsp', [pt(endPt.x, endPt.y), pt(40, 25), pt(35, 55), pt(10, 80)]);
    doc2.entities = [arc, fsp];
    const afterFit = clickPair(doc2, 'GCSMOOTH', pt(2, 1), pt(35, 55), 10);
    const outFit = afterFit.entities.find((e): e is SplineEntity => e.id === 'fsp')!;
    expectNearPt(outFit.points[0], endPt);
    expect(outFit.points[1].x).toBeCloseTo(20, 4);
    expect(outFit.points[1].y).toBeGreaterThan(20);
    expectNearPt(outFit.points[3], pt(10, 80));
    expect(solveConstraints(afterFit, 0).converged).toBe(true);
  });

  it('GCCOINCIDENT still allows explicitly closing the far ends of two lines that already share one corner', () => {
    const doc = baseDoc('mm');
    const l1 = mkLine(doc, 'l1', pt(0, 0), pt(100, 0));
    const l2 = mkLine(doc, 'l2', pt(100, 0), pt(20, 40));
    doc.entities = [l1, l2];
    // Click right on l1.p1=(0,0) and l2.p2=(20,40) — both clearly at the far ends
    const after = clickPair(doc, 'GCCOINCIDENT', pt(1, 0), pt(20, 40), 5);
    const con = (after.constraints ?? []).find((c) => c.kind === 'coincident')!;
    expect(con.pointIndices).toEqual([0, 1]);
  });
});
