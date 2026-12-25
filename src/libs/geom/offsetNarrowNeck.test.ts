import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import {
  bulgeToArc,
  dist,
  offsetPolyline,
  offsetPolylineDetailed,
  polylineSignedArea,
  samplePolyline,
  type Point2D,
  type PolylineVertex,
} from './index';

function segsCrossStrict(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, eps = 1e-7): boolean {
  const orient = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = orient(a1, a2, b1);
  const o2 = orient(a1, a2, b2);
  const o3 = orient(b1, b2, a1);
  const o4 = orient(b1, b2, a2);
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

function assertNoSelfIntersection(verts: readonly PolylineVertex[], closed: boolean): void {
  const pts = samplePolyline(verts, closed);
  const n = closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-6 ? pts.slice(0, -1) : pts;
  const edgeCount = closed ? n.length : n.length - 1;
  for (let i = 0; i < edgeCount; i++) {
    const a1 = n[i];
    const a2 = n[(i + 1) % n.length];
    for (let j = i + 2; j < edgeCount; j++) {
      if (closed && i === 0 && j === edgeCount - 1) continue;
      const b1 = n[j];
      const b2 = n[(j + 1) % n.length];
      expect(segsCrossStrict(a1, a2, b1, b2)).toBe(false);
    }
  }
}

/** Hausdorff-style max vertex/edge distance from sampled `actual` to reference `expected` loop/chain (<= tol mm). */
function maxVertexErrorToExpected(actual: readonly PolylineVertex[], expected: readonly Point2D[], closed: boolean): number {
  const pts = samplePolyline(actual, closed);
  let maxErr = 0;
  const m = expected.length;
  const edgeCount = closed ? m : m - 1;
  for (const p of pts) {
    let best = Infinity;
    for (let i = 0; i < edgeCount; i++) {
      const a = expected[i];
      const b = expected[(i + 1) % m];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      if (d < best) best = d;
    }
    if (best > maxErr) maxErr = best;
  }
  return maxErr;
}

describe('offsetPolylineDetailed — narrow necks, notches, arcs, corners, self-intersection & AutoCAD LT facit', () => {
  const H_SHAPE: PolylineVertex[] = [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 60, y: 40 },
    { x: 60, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    { x: 0, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 40 }, { x: 0, y: 40 },
  ];

  it('1. H-shape 100x100 with 20mm neck, OFFSET 15 inward splits into 2 clean rectangles totaling 1400 mm²', () => {
    const res = offsetPolylineDetailed(H_SHAPE, true, 15, { x: 50, y: 20 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(2);
    let totalArea = 0;
    for (const part of res.polylines) {
      expect(part.closed).toBe(true);
      assertNoSelfIntersection(part.vertices, true);
      const area = Math.abs(polylineSignedArea(part.vertices, true));
      expect(area).toBeCloseTo(700, 3);
      totalArea += area;
    }
    expect(totalArea).toBeCloseTo(1400, 3);

    // Verify exact coordinates against AutoCAD LT facit (<= 0.001 mm)
    const expBottom = [{ x: 15, y: 15 }, { x: 85, y: 15 }, { x: 85, y: 25 }, { x: 15, y: 25 }];
    const expTop = [{ x: 15, y: 75 }, { x: 85, y: 75 }, { x: 85, y: 85 }, { x: 15, y: 85 }];
    const errs = res.polylines.map((p) =>
      Math.min(maxVertexErrorToExpected(p.vertices, expBottom, true), maxVertexErrorToExpected(p.vertices, expTop, true)),
    );
    expect(Math.max(...errs)).toBeLessThanOrEqual(0.001);

    // Also verify CW source orientation produces the exact same 2 parts
    const cwRes = offsetPolylineDetailed([...H_SHAPE].reverse(), true, 15, { x: 50, y: 20 });
    expect(cwRes.status).toBe('ok');
    expect(cwRes.polylines).toHaveLength(2);
    expect(
      cwRes.polylines.reduce((s, p) => s + Math.abs(polylineSignedArea(p.vertices, true)), 0),
    ).toBeCloseTo(1400, 3);
  });

  it('2. U-shape 100x100 with 20mm notch, OFFSET 15 outward closes the notch cleanly to 130x130', () => {
    const uShape: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 60, y: 100 },
      { x: 60, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 100 }, { x: 0, y: 100 },
    ];
    const res = offsetPolylineDetailed(uShape, true, 15, { x: 50, y: -30 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(1);
    expect(res.polylines[0].closed).toBe(true);
    assertNoSelfIntersection(res.polylines[0].vertices, true);
    expect(Math.abs(polylineSignedArea(res.polylines[0].vertices, true))).toBeCloseTo(130 * 130, 3);
    const exp = [{ x: -15, y: -15 }, { x: 115, y: -15 }, { x: 115, y: 115 }, { x: -15, y: 115 }];
    expect(maxVertexErrorToExpected(res.polylines[0].vertices, exp, true)).toBeLessThanOrEqual(0.001);
  });

  it('3. Keyhole 100x120 with 10mm neck into 50x50 chamber, OFFSET 10 outward yields outer 120x140 + inner 30x30 cavity', () => {
    const keyhole: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 120 }, { x: 55, y: 120 },
      { x: 55, y: 90 }, { x: 75, y: 90 }, { x: 75, y: 40 }, { x: 25, y: 40 },
      { x: 25, y: 90 }, { x: 45, y: 90 }, { x: 45, y: 120 }, { x: 0, y: 120 },
    ];
    const res = offsetPolylineDetailed(keyhole, true, 10, { x: 50, y: -30 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(2);
    const areas = res.polylines.map((p) => Math.abs(polylineSignedArea(p.vertices, true))).sort((a, b) => b - a);
    expect(areas[0]).toBeCloseTo(120 * 140, 3);
    expect(areas[1]).toBeCloseTo(30 * 30, 3);
    for (const part of res.polylines) assertNoSelfIntersection(part.vertices, true);
  });

  it('4. Barbell with R=20 semicircular arcs and 10mm waist, OFFSET 8 inward splits into 2 exact R=12 arc parts', () => {
    const barbell: PolylineVertex[] = [
      { x: 20, y: 40, bulge: 1 },
      { x: 20, y: 0 }, { x: 35, y: 0 }, { x: 35, y: 15 }, { x: 65, y: 15 }, { x: 65, y: 0 },
      { x: 80, y: 0, bulge: 1 },
      { x: 80, y: 40 }, { x: 65, y: 40 }, { x: 65, y: 25 }, { x: 35, y: 25 }, { x: 35, y: 40 },
    ];
    const res = offsetPolylineDetailed(barbell, true, 8, { x: 50, y: 20 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(2);
    // Exact analytic area of each lobe: semicircle R=12 (72*pi) + rectangle 7x24 (168)
    const expectedLobeArea = 0.5 * Math.PI * 12 * 12 + 7 * 24;
    for (const part of res.polylines) {
      expect(part.closed).toBe(true);
      assertNoSelfIntersection(part.vertices, true);
      expect(Math.abs(polylineSignedArea(part.vertices, true))).toBeCloseTo(expectedLobeArea, 2);
      const arcs = part.vertices
        .map((v, i) => (v.bulge ? bulgeToArc(v, part.vertices[(i + 1) % part.vertices.length], v.bulge) : null))
        .filter((a): a is NonNullable<typeof a> => a !== null);
      expect(arcs.length).toBeGreaterThanOrEqual(1);
      for (const a of arcs) expect(a.radius).toBeCloseTo(12, 4);
    }
  });

  it('5. Opposing concave arcs pinching inward (R=20 & R=22, OFFSET 12) split into 2 curved lobes matching AutoCAD LT', () => {
    const pinchedArcs: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 30, y: 0, bulge: -1 }, { x: 70, y: 0 }, { x: 100, y: 0 },
      { x: 100, y: 60 }, { x: 72, y: 60, bulge: -1 }, { x: 28, y: 60 }, { x: 0, y: 60 },
    ];
    const res = offsetPolylineDetailed(pinchedArcs, true, 12, { x: 20, y: 20 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(2);
    const pinchLeft = { x: 36.25991266, y: 28.9 };
    const pinchRight = { x: 63.74008734, y: 28.9 };
    let foundLeft = false;
    let foundRight = false;
    for (const part of res.polylines) {
      assertNoSelfIntersection(part.vertices, true);
      if (part.vertices.some((v) => dist(v, pinchLeft) < 0.001)) foundLeft = true;
      if (part.vertices.some((v) => dist(v, pinchRight) < 0.001)) foundRight = true;
    }
    expect(foundLeft).toBe(true);
    expect(foundRight).toBe(true);
  });

  it('6. Acute and obtuse corners inward split + outward miter + deep V-notch match AutoCAD LT <= 0.001 mm', () => {
    const bowtieWing: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 130, y: 20 }, { x: 100, y: 40 },
      { x: 60, y: 40 }, { x: 50, y: 15 }, { x: 40, y: 40 }, { x: 0, y: 40 }, { x: -30, y: 20 },
    ];
    // Inward by 10 -> splits into 2 pentagonal wings
    const inRes = offsetPolylineDetailed(bowtieWing, true, 10, { x: 10, y: 20 });
    expect(inRes.status).toBe('ok');
    expect(inRes.polylines).toHaveLength(2);
    const expLeft = [
      { x: 3.02775638, y: 10 }, { x: 41.22967039, y: 10 }, { x: 33.22967039, y: 30 },
      { x: 3.02775638, y: 30 }, { x: -11.97224362, y: 20 },
    ];
    const expRight = [
      { x: 58.77032961, y: 10 }, { x: 96.97224362, y: 10 }, { x: 111.97224362, y: 20 },
      { x: 96.97224362, y: 30 }, { x: 66.77032961, y: 30 },
    ];
    for (const part of inRes.polylines) {
      assertNoSelfIntersection(part.vertices, true);
      const err = Math.min(
        maxVertexErrorToExpected(part.vertices, expLeft, true),
        maxVertexErrorToExpected(part.vertices, expRight, true),
      );
      expect(err).toBeLessThanOrEqual(0.001);
    }

    // Outward by 10 -> 1 mitered polygon
    const outRes = offsetPolylineDetailed(bowtieWing, true, 10, { x: 50, y: -30 });
    expect(outRes.status).toBe('ok');
    expect(outRes.polylines).toHaveLength(1);
    const expOut = [
      { x: -3.02775638, y: -10 }, { x: 103.02775638, y: -10 }, { x: 148.02775638, y: 20 },
      { x: 103.02775638, y: 50 }, { x: 53.22967039, y: 50 }, { x: 50, y: 41.92582404 },
      { x: 46.77032961, y: 50 }, { x: -3.02775638, y: 50 }, { x: -48.02775638, y: 20 },
    ];
    expect(maxVertexErrorToExpected(outRes.polylines[0].vertices, expOut, true)).toBeLessThanOrEqual(0.001);

    // Deep V-notch whose miter shoots past bottom edge -> splits cleanly into 2 trapezoids
    const vNotch: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 55, y: 100 },
      { x: 50, y: 50 }, { x: 45, y: 100 }, { x: 0, y: 100 },
    ];
    const vRes = offsetPolylineDetailed(vNotch, true, 10, { x: 10, y: 20 });
    expect(vRes.status).toBe('ok');
    expect(vRes.polylines).toHaveLength(2);
    const vLeft = [{ x: 10, y: 10 }, { x: 43.95012438, y: 10 }, { x: 35.95012438, y: 90 }, { x: 10, y: 90 }];
    const vRight = [{ x: 56.04987562, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 64.04987562, y: 90 }];
    for (const part of vRes.polylines) {
      assertNoSelfIntersection(part.vertices, true);
      const err = Math.min(
        maxVertexErrorToExpected(part.vertices, vLeft, true),
        maxVertexErrorToExpected(part.vertices, vRight, true),
      );
      expect(err).toBeLessThanOrEqual(0.001);
    }
  });

  it('7. Non-tangent line+arc corners (outward, disjoint inward swing arcs, rounded H collapsing fillets) match AutoCAD LT', () => {
    const domeRect: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 },
      { x: 75, y: 50, bulge: 1 }, { x: 25, y: 50 }, { x: 0, y: 50 },
    ];
    // Disjoint inward by 15 -> inserts R=15 quarter-circle corner swing arcs (bulge = -tan(pi/8))
    const d15 = offsetPolylineDetailed(domeRect, true, 15, { x: 50, y: 20 });
    expect(d15.status).toBe('ok');
    expect(d15.polylines).toHaveLength(1);
    assertNoSelfIntersection(d15.polylines[0].vertices, true);
    const d15Arcs = d15.polylines[0].vertices
      .map((v, i) => (v.bulge ? bulgeToArc(v, d15.polylines[0].vertices[(i + 1) % d15.polylines[0].vertices.length], v.bulge) : null))
      .filter((a): a is NonNullable<typeof a> => a !== null);
    expect(d15Arcs).toHaveLength(3); // two R=15 swing arcs + one R=10 top semicircle

    // Rounded H-shape with R=5 corner fillets collapsing at d=15 -> still splits cleanly into 2 rectangles!
    const b90 = Math.tan(Math.PI / 8);
    const roundedH: PolylineVertex[] = [
      { x: 5, y: 0 }, { x: 95, y: 0, bulge: b90 },
      { x: 100, y: 5 }, { x: 100, y: 35, bulge: b90 },
      { x: 95, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 95, y: 60, bulge: b90 },
      { x: 100, y: 65 }, { x: 100, y: 95, bulge: b90 },
      { x: 95, y: 100 }, { x: 5, y: 100, bulge: b90 },
      { x: 0, y: 95 }, { x: 0, y: 65, bulge: b90 },
      { x: 5, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 40 }, { x: 5, y: 40, bulge: b90 },
      { x: 0, y: 35 }, { x: 0, y: 5, bulge: b90 },
    ];
    const rhRes = offsetPolylineDetailed(roundedH, true, 15, { x: 50, y: 20 });
    expect(rhRes.status).toBe('ok');
    expect(rhRes.polylines).toHaveLength(2);
    expect(
      rhRes.polylines.reduce((s, p) => s + Math.abs(polylineSignedArea(p.vertices, true)), 0),
    ).toBeCloseTo(1400, 3);
  });

  it('8. Exact neck width = 2*d splits cleanly without duplicate slit edges', () => {
    const exactNeckH: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 65, y: 40 },
      { x: 65, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 100 }, { x: 0, y: 100 },
      { x: 0, y: 60 }, { x: 35, y: 60 }, { x: 35, y: 40 }, { x: 0, y: 40 },
    ];
    const res = offsetPolylineDetailed(exactNeckH, true, 15, { x: 50, y: 20 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(2);
    expect(res.polylines.reduce((s, p) => s + Math.abs(polylineSignedArea(p.vertices, true)), 0)).toBeCloseTo(1400, 3);
  });

  it('9. Total collapse returns status no-room with 0 polylines', () => {
    const sq: PolylineVertex[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
    const r15 = offsetPolylineDetailed(sq, true, 15, { x: 10, y: 10 });
    expect(r15.status).toBe('no-room');
    expect(r15.polylines).toHaveLength(0);

    const r10 = offsetPolylineDetailed(sq, true, 10, { x: 10, y: 10 });
    expect(r10.status).toBe('no-room');
    expect(r10.polylines).toHaveLength(0);
  });

  it('10. Self-intersecting source polyline (closed bowtie or open crossing) is rejected with self-intersecting status', () => {
    const bowtie: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 },
    ];
    const res = offsetPolylineDetailed(bowtie, true, 10, { x: 20, y: 50 });
    expect(res.status).toBe('self-intersecting');
    expect(res.polylines).toHaveLength(0);
    expect(offsetPolyline(bowtie, true, 10, { x: 20, y: 50 })).toBeNull();

    const openCross: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 50 }, { x: 50, y: -20 },
    ];
    const openRes = offsetPolylineDetailed(openCross, false, 10, { x: 50, y: 10 });
    expect(openRes.status).toBe('self-intersecting');
    expect(openRes.polylines).toHaveLength(0);
  });

  it('11. Open polylines that self-intersect after offset follow AutoCAD LT rules (trim loop / collapse to none / keep chamber)', () => {
    // Open U inward by 15 -> collapses to no-room
    const openU: PolylineVertex[] = [{ x: 0, y: 100 }, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 }];
    const uRes = offsetPolylineDetailed(openU, false, 15, { x: 10, y: 20 });
    expect(uRes.status).toBe('no-room');
    expect(uRes.polylines).toHaveLength(0);

    // Open hairpin -> trims crossing loop to (0,15)-(5,15)-(5,55)-(80,55)
    const hairpin: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 40 }, { x: 80, y: 40 },
    ];
    const hRes = offsetPolylineDetailed(hairpin, false, 15, { x: 20, y: 10 });
    expect(hRes.status).toBe('ok');
    expect(hRes.polylines).toHaveLength(1);
    expect(hRes.polylines[0].closed).toBe(false);
    assertNoSelfIntersection(hRes.polylines[0].vertices, false);
    const expHairpin = [{ x: 0, y: 15 }, { x: 5, y: 15 }, { x: 5, y: 55 }, { x: 80, y: 55 }];
    expect(maxVertexErrorToExpected(hRes.polylines[0].vertices, expHairpin, false)).toBeLessThanOrEqual(0.001);

    // Open omega with deep chamber -> 1 open line + 1 closed chamber
    const openKeyhole: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 45, y: 0 }, { x: 45, y: 30 }, { x: 25, y: 30 }, { x: 25, y: 80 },
      { x: 75, y: 80 }, { x: 75, y: 30 }, { x: 55, y: 30 }, { x: 55, y: 0 }, { x: 100, y: 0 },
    ];
    const okRes = offsetPolylineDetailed(openKeyhole, false, 10, { x: 10, y: -20 });
    expect(okRes.status).toBe('ok');
    expect(okRes.polylines).toHaveLength(2);
    const openPart = okRes.polylines.find((p) => !p.closed);
    const closedPart = okRes.polylines.find((p) => p.closed);
    expect(openPart).toBeDefined();
    expect(closedPart).toBeDefined();
    expect(Math.abs(polylineSignedArea(closedPart!.vertices, true))).toBeCloseTo(900, 3);
    expect(maxVertexErrorToExpected(openPart!.vertices, [{ x: 0, y: -10 }, { x: 100, y: -10 }], false)).toBeLessThanOrEqual(0.001);

    // Open S-kink -> trims self-intersection to (15,0)-(15,5)-(55,5)-(55,60)
    const sKink: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 0, y: 40 }, { x: 20, y: 40 }, { x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 60 },
    ];
    const sRes = offsetPolylineDetailed(sKink, false, 15, { x: 20, y: 10 });
    expect(sRes.status).toBe('ok');
    expect(sRes.polylines).toHaveLength(1);
    expect(sRes.polylines[0].closed).toBe(false);
    expect(
      maxVertexErrorToExpected(sRes.polylines[0].vertices, [{ x: 15, y: 0 }, { x: 15, y: 5 }, { x: 55, y: 5 }, { x: 55, y: 60 }], false),
    ).toBeLessThanOrEqual(0.001);
  });

  it('12. 2000-vertex closed shape with narrow neck offsets fast without stuttering preview', () => {
    // A dumbbell of about n vertices: two smooth lobes (R = 50) connected by a 20 mm narrow neck.
    const dumbbell = (n: number): PolylineVertex[] => {
      const verts: PolylineVertex[] = [];
      const lobeSegs = n / 2;
      // Left circle centered at (-60, 0), from angle +asin(10/50) around to 2*pi - asin(10/50)
      const aNeck = Math.asin(10 / 50);
      for (let i = 0; i <= lobeSegs; i++) {
        const a = aNeck + ((2 * Math.PI - 2 * aNeck) * i) / lobeSegs;
        verts.push({ x: -60 + 50 * Math.cos(a), y: 50 * Math.sin(a) });
      }
      // Right circle centered at (+60, 0), from pi + aNeck around to 3*pi - aNeck
      for (let i = 0; i <= lobeSegs; i++) {
        const a = Math.PI + aNeck + ((2 * Math.PI - 2 * aNeck) * i) / lobeSegs;
        verts.push({ x: 60 + 50 * Math.cos(a), y: 50 * Math.sin(a) });
      }
      return verts;
    };
    expect(dumbbell(2000).length).toBeGreaterThanOrEqual(2000);

    // Speed for live preview, measured against itself in the same run (500 vs 2000 vertices) so a busy PC never
    // fails it; a fixed millisecond limit did (366 ms against 150 ms while other tests ran). A slower complexity
    // class still fails: linear-ish code gives about 4, quadratic about 16, the limit is 8.
    expectGrowth({
      label: 'OFFSET narrow-neck dumbbell',
      sizes: [500, 2000],
      prepare: dumbbell,
      measure: (verts) => offsetPolylineDetailed(verts, true, 15, { x: -60, y: 0 }),
      check: (res) => {
        expect(res.status).toBe('ok');
        expect(res.polylines).toHaveLength(2);
        for (const p of res.polylines) {
          expect(p.closed).toBe(true);
          expect(Math.abs(polylineSignedArea(p.vertices, true))).toBeGreaterThan(3000);
        }
      },
    });
  });
});
