import { describe, expect, it } from 'vitest';
import { Arc2D, Circle2D, CurvePrimitive, Point2D, PolylineVertex, TWO_PI } from './types';
import { arcSweepCCW, cross, dist, dot, norm, rotatePoint, sub } from './vec';
import {
  arcEndpoints,
  arcLength,
  arcMidpoint,
  decomposePolyline,
  polygonSignedArea,
  polylineLength,
  regularPolygonVertices,
} from './curves';
import { BooleanOp, booleanLoops2D, booleanPolygons2D, polygonBooleanArea } from './boolean2d';
import {
  arcContinueFromTangent,
  arcFromStartCenterAngle,
  arcFromStartCenterEnd,
  arcFromStartCenterLength,
  arcFromStartEndDirection,
  blendCurves,
  circleFromTTT,
  generateHelix2D,
  insertSplinePoint,
  polygonFromEdge,
  rectangAdvancedVertices,
  removeSplinePoint,
  reversePoints,
  reversePolylineVertices,
  sampleBSplineCV,
  sampleEllipticalArc,
} from './curves2d';

const P = (x: number, y: number): Point2D => ({ x, y });
const rect = (x: number, y: number, w: number, h: number): Point2D[] => [
  P(x, y),
  P(x + w, y),
  P(x + w, y + h),
  P(x, y + h),
];
const signedSum = (loops: Point2D[][]): number => loops.reduce((s, l) => s + polygonSignedArea(l), 0);
const expectPt = (a: Point2D, b: Point2D, digits = 8): void => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('2D polygon booleans', () => {
  const A = rect(0, 0, 10, 10);

  it('overlapping squares: exact areas and vertices', () => {
    const B = rect(5, 5, 10, 10);
    const u = booleanPolygons2D(A, B, 'union');
    expect(u).toHaveLength(1);
    expect(u[0]).toHaveLength(8);
    expect(signedSum(u)).toBe(175);
    const s = booleanPolygons2D(A, B, 'subtract');
    expect(s).toHaveLength(1);
    expect(s[0]).toHaveLength(6);
    expect(signedSum(s)).toBe(75);
    const i = booleanPolygons2D(A, B, 'intersect');
    expect(i).toHaveLength(1);
    expect(i[0]).toHaveLength(4);
    expect(signedSum(i)).toBe(25);
  });

  it('does not depend on input orientation or on a repeated closing point', () => {
    const B = rect(5, 5, 10, 10).reverse();
    expect(signedSum(booleanPolygons2D([...A, A[0]], B, 'subtract'))).toBe(75);
    expect(signedSum(booleanPolygons2D([...A].reverse(), [...B, B[0]], 'union'))).toBe(175);
  });

  it('contained polygon: subtract creates a CW hole', () => {
    const inner = rect(2, 2, 4, 4);
    const s = booleanPolygons2D(A, inner, 'subtract');
    expect(s).toHaveLength(2);
    expect(polygonSignedArea(s[0])).toBe(100);
    expect(polygonSignedArea(s[1])).toBe(-16);
    expect(polygonBooleanArea(s)).toBe(84);
    expect(booleanPolygons2D(inner, A, 'subtract')).toEqual([]);
    expect(signedSum(booleanPolygons2D(A, inner, 'union'))).toBe(100);
    expect(signedSum(booleanPolygons2D(A, inner, 'intersect'))).toBe(16);
  });

  it('disjoint polygons', () => {
    const B = rect(20, 0, 5, 5);
    const u = booleanPolygons2D(A, B, 'union');
    expect(u).toHaveLength(2);
    expect(signedSum(u)).toBe(125);
    expect(signedSum(booleanPolygons2D(A, B, 'subtract'))).toBe(100);
    expect(booleanPolygons2D(A, B, 'intersect')).toEqual([]);
  });

  it('identical polygons', () => {
    expect(signedSum(booleanPolygons2D(A, A, 'union'))).toBe(100);
    expect(signedSum(booleanPolygons2D(A, A, 'intersect'))).toBe(100);
    expect(booleanPolygons2D(A, A, 'subtract')).toEqual([]);
  });

  it('shared and partially overlapping collinear edges', () => {
    const full = booleanPolygons2D(A, rect(10, 0, 10, 10), 'union');
    expect(full).toHaveLength(1);
    expect(full[0]).toHaveLength(4);
    expect(signedSum(full)).toBe(200);

    const part = booleanPolygons2D(A, rect(10, 3, 5, 4), 'union');
    expect(part).toHaveLength(1);
    expect(part[0]).toHaveLength(8);
    expect(signedSum(part)).toBe(120);
    expect(booleanPolygons2D(A, rect(10, 3, 5, 4), 'intersect')).toEqual([]);
    expect(booleanPolygons2D(A, rect(10, 3, 5, 4), 'subtract')).toEqual([A]);

    // Notch whose edge lies on A's edge
    const notch = booleanPolygons2D(A, rect(8, 3, 2, 4), 'subtract');
    expect(notch).toHaveLength(1);
    expect(notch[0]).toHaveLength(8);
    expect(signedSum(notch)).toBe(92);

    // Tool that splits the operand in two
    const split = booleanPolygons2D(A, rect(4, 0, 2, 10), 'subtract');
    expect(split).toHaveLength(2);
    expect(split.map(polygonSignedArea)).toEqual([40, 40]);
  });

  it('corner contact keeps two simple loops', () => {
    const u = booleanPolygons2D(A, rect(10, 10, 5, 5), 'union');
    expect(u.map(polygonSignedArea)).toEqual([100, 25]);
    expect(booleanPolygons2D(A, rect(10, 10, 5, 5), 'intersect')).toEqual([]);
  });

  it('hole touching the outer boundary at one vertex stays a separate CW hole', () => {
    const diamond = [P(5, 0), P(7, 2), P(5, 4), P(3, 2)];
    const s = booleanPolygons2D(A, diamond, 'subtract');
    expect(s).toHaveLength(2);
    expect(polygonSignedArea(s[0])).toBe(100);
    expect(polygonSignedArea(s[1])).toBe(-8);
  });

  it('L-shapes', () => {
    const L1 = [P(0, 0), P(6, 0), P(6, 2), P(2, 2), P(2, 6), P(0, 6)];
    const L2 = [P(6, 6), P(0, 6), P(0, 4), P(4, 4), P(4, 0), P(6, 0)];
    const u = booleanPolygons2D(L1, L2, 'union');
    expect(u).toHaveLength(2); // square ring
    expect(signedSum(u)).toBe(32);
    expect(signedSum(booleanPolygons2D(L1, L2, 'intersect'))).toBe(8);
    expect(signedSum(booleanPolygons2D(L1, L2, 'subtract'))).toBe(12);
  });

  it('multi-loop regions with holes', () => {
    const ring = [A, rect(2, 2, 6, 6)];
    expect(polygonBooleanArea(ring)).toBe(64);
    expect(signedSum(booleanLoops2D(ring, [rect(4, 4, 2, 2)], 'union'))).toBe(68); // island
    expect(signedSum(booleanLoops2D(ring, [rect(2, 2, 6, 6)], 'union'))).toBe(100); // plug
    expect(signedSum(booleanLoops2D(ring, [rect(0, 0, 5, 10)], 'intersect'))).toBe(32);
    const nested = booleanLoops2D([...ring, rect(3, 3, 4, 4)], [rect(4, 4, 2, 2)], 'subtract');
    expect(nested.map(polygonSignedArea)).toEqual([100, -36, 16, -4]);
  });

  it('empty and degenerate operands', () => {
    expect(booleanLoops2D([], [], 'union')).toEqual([]);
    expect(signedSum(booleanLoops2D([A], [], 'union'))).toBe(100);
    expect(signedSum(booleanLoops2D([], [A], 'union'))).toBe(100);
    expect(signedSum(booleanLoops2D([A], [], 'subtract'))).toBe(100);
    expect(booleanLoops2D([A], [], 'intersect')).toEqual([]);
    expect(booleanPolygons2D([P(0, 0), P(5, 0), P(10, 0)], [], 'union')).toEqual([]);
    expect(polygonBooleanArea([[P(1, 1), P(1, 1), P(1, 1)]])).toBe(0);
  });

  it('self-intersecting input is resolved even-odd', () => {
    const bow = [P(0, 0), P(2, 2), P(2, 0), P(0, 2)];
    expect(polygonBooleanArea([bow])).toBeCloseTo(2, 12);
    expect(booleanLoops2D([bow], [], 'union')).toHaveLength(2);
  });

  it('circles: lens area and inclusion-exclusion', () => {
    const c1 = regularPolygonVertices(P(0, 0), 720, 10);
    const c2 = regularPolygonVertices(P(10, 0), 720, 10);
    const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(300);
    const i = polygonBooleanArea(booleanPolygons2D(c1, c2, 'intersect'));
    expect(Math.abs(i / lens - 1)).toBeLessThan(1e-4);
    const u = polygonBooleanArea(booleanPolygons2D(c1, c2, 'union'));
    expect(u + i).toBeCloseTo(2 * polygonSignedArea(c1), 8);
  });

  it('snaps float noise and survives large coordinates', () => {
    const ang = 0.37;
    const o = P(612345.678, 6154321.123);
    const place = (l: Point2D[]): Point2D[] => l.map((p) => rotatePoint(P(p.x + o.x, p.y + o.y), o, ang));
    const u = booleanPolygons2D(place(A), place(rect(10, 0, 10, 10)), 'union');
    expect(u).toHaveLength(1);
    expect(u[0]).toHaveLength(4);
    expect(polygonBooleanArea(u)).toBeCloseTo(200, 5);
    expect(polygonBooleanArea(booleanPolygons2D(place(A), place(rect(5, 5, 10, 10)), 'subtract'))).toBeCloseTo(75, 5);
  });

  it('random integer rectangle sets match an exact cell raster (many collinear overlaps)', () => {
    const rand = rng(12345);
    const N = 12;
    const ri = (n: number): number => Math.floor(rand() * n);
    for (let trial = 0; trial < 250; trial++) {
      const make = (): Point2D[][] =>
        Array.from({ length: 1 + ri(4) }, () => {
          const x = ri(N - 1);
          const y = ri(N - 1);
          return rect(x, y, 1 + ri(N - x), 1 + ri(N - y));
        });
      const a = make();
      const b = make();
      const cell = (loops: Point2D[][], x: number, y: number): boolean =>
        loops.filter((l) => x >= l[0].x && x < l[2].x && y >= l[0].y && y < l[2].y).length % 2 === 1;
      for (const op of ['union', 'subtract', 'intersect'] as BooleanOp[]) {
        let want = 0;
        for (let x = 0; x < N; x++) {
          for (let y = 0; y < N; y++) {
            const ia = cell(a, x, y);
            const ib = cell(b, x, y);
            if (op === 'union' ? ia || ib : op === 'intersect' ? ia && ib : ia && !ib) want++;
          }
        }
        const res = booleanLoops2D(a, b, op);
        expect(signedSum(res)).toBe(want);
        expect(polygonBooleanArea(res)).toBe(want);
      }
    }
  });

  it('random star polygons satisfy inclusion-exclusion and difference identities', () => {
    const rand = rng(777);
    const star = (): Point2D[] => {
      const n = 5 + Math.floor(rand() * 30);
      const cx = rand() * 6;
      const cy = rand() * 6;
      return Array.from({ length: n }, (_, i) => {
        const r = 2 + rand() * 8;
        const a = (TWO_PI * i) / n;
        return P(cx + r * Math.cos(a), cy + r * Math.sin(a));
      });
    };
    for (let trial = 0; trial < 150; trial++) {
      const a = star();
      const b = star();
      const areaA = polygonSignedArea(a);
      const areaB = polygonSignedArea(b);
      const u = signedSum(booleanPolygons2D(a, b, 'union'));
      const i = signedSum(booleanPolygons2D(a, b, 'intersect'));
      const d1 = signedSum(booleanPolygons2D(a, b, 'subtract'));
      const d2 = signedSum(booleanPolygons2D(b, a, 'subtract'));
      expect(u + i).toBeCloseTo(areaA + areaB, 6);
      expect(d1 + i).toBeCloseTo(areaA, 6);
      expect(d2 + i).toBeCloseTo(areaB, 6);
    }
  });
});

describe('BLEND', () => {
  it('hits both endpoints and leaves along both outward tangents', () => {
    const p1 = P(0, 0);
    const t1 = norm(P(1, 0.5));
    const p2 = P(10, 5);
    const t2 = norm(P(-1, 2));
    const pts = blendCurves(p1, t1, p2, t2, 2000);
    expect(pts).toHaveLength(2001);
    expect(pts[0]).toEqual(p1);
    expect(pts[2000]).toEqual(p2);
    expect(dot(norm(sub(pts[1], pts[0])), t1)).toBeGreaterThan(1 - 1e-6);
    expect(dot(norm(sub(pts[1999], pts[2000])), t2)).toBeGreaterThan(1 - 1e-6);
  });

  it('collinear ends give a straight line', () => {
    for (const p of blendCurves(P(0, 0), P(1, 0), P(9, 0), P(-1, 0))) expect(p.y).toBe(0);
  });

  it('follows a circle across a quarter and a half circle gap', () => {
    for (const p of blendCurves(P(10, 0), P(0, 1), P(0, 10), P(1, 0))) {
      expect(Math.abs(Math.hypot(p.x, p.y) - 10)).toBeLessThan(0.01);
    }
    for (const p of blendCurves(P(10, 0), P(0, 1), P(-10, 0), P(0, 1))) {
      expect(Math.abs(Math.hypot(p.x, p.y) - 10)).toBeLessThan(0.3);
    }
  });

  it('handles coincident ends', () => {
    expect(blendCurves(P(1, 1), P(1, 0), P(1, 1), P(0, 1))).toEqual([P(1, 1), P(1, 1)]);
  });
});

describe('SPLINE CV, SPLINEDIT and REVERSE', () => {
  it('clamped cubic with 4 CVs equals the Bezier curve', () => {
    const cps = [P(0, 0), P(1, 3), P(4, 3), P(5, 0)];
    const pts = sampleBSplineCV(cps, 3, false, 10);
    expect(pts).toHaveLength(11);
    expect(pts[0]).toEqual(cps[0]);
    expect(pts[10]).toEqual(cps[3]);
    pts.forEach((p, i) => {
      const t = i / 10;
      const s = 1 - t;
      const w = [s ** 3, 3 * s * s * t, 3 * s * t * t, t ** 3];
      expectPt(p, P(
        cps.reduce((m, c, k) => m + w[k] * c.x, 0),
        cps.reduce((m, c, k) => m + w[k] * c.y, 0),
      ));
    });
  });

  it('clamped multi-span spline: known quadratic knot value and end tangents', () => {
    const cps = [P(0, 0), P(2, 4), P(6, 4), P(8, 0)];
    const pts = sampleBSplineCV(cps, 2, false, 100);
    expect(pts).toHaveLength(201);
    expectPt(pts[100], P(4, 4)); // interior knot = midpoint of CV 1 and 2
    expect(Math.abs(cross(norm(sub(pts[1], pts[0])), norm(P(2, 4))))).toBeLessThan(0.01);
    for (let i = 1; i < pts.length; i++) expect(dist(pts[i], pts[i - 1])).toBeLessThan(0.2);
  });

  it('degree 1 is the control polygon and the degree is clamped', () => {
    const cps = [P(0, 0), P(1, 1), P(2, 0)];
    expect(sampleBSplineCV(cps, 1, false, 1)).toEqual(cps);
    const line = sampleBSplineCV([P(0, 0), P(4, 2)], 3, false, 4);
    expectPt(line[2], P(2, 1));
    expect(sampleBSplineCV([P(1, 2)])).toEqual([P(1, 2)]);
  });

  it('closed spline is periodic, smooth at the seam and symmetric', () => {
    const cps = rect(-1, -1, 2, 2);
    const pts = sampleBSplineCV(cps, 3, true, 8);
    expect(pts).toHaveLength(33);
    expect(pts[0]).toEqual(pts[32]);
    const seamIn = norm(sub(pts[32], pts[31]));
    const seamOut = norm(sub(pts[1], pts[0]));
    expect(dot(seamIn, seamOut)).toBeGreaterThan(0.97);
    for (let i = 0; i < 24; i++) {
      expectPt(rotatePoint(pts[i], P(0, 0), Math.PI / 2), pts[i + 8]);
    }
    expect(sampleBSplineCV([...cps, cps[0]], 3, true, 8)).toEqual(pts);
  });

  it('insert, remove and reverse points without mutating input', () => {
    const pts = [P(0, 0), P(1, 1), P(2, 0)];
    expect(insertSplinePoint(pts, 1, P(9, 9))).toEqual([P(0, 0), P(9, 9), P(1, 1), P(2, 0)]);
    expect(insertSplinePoint(pts, 99, P(9, 9))[3]).toEqual(P(9, 9));
    expect(insertSplinePoint(pts, -5, P(9, 9))[0]).toEqual(P(9, 9));
    expect(removeSplinePoint(pts, 1)).toEqual([P(0, 0), P(2, 0)]);
    expect(removeSplinePoint(pts, 7)).toEqual(pts);
    expect(removeSplinePoint([P(0, 0), P(1, 1)], 0)).toHaveLength(2);
    expect(reversePoints([1, 2, 3])).toEqual([3, 2, 1]);
    expect(pts).toEqual([P(0, 0), P(1, 1), P(2, 0)]);
  });

  it('reversePolylineVertices inverts and shifts bulges (open)', () => {
    const v: PolylineVertex[] = [
      { x: 0, y: 0, bulge: 0.5 },
      { x: 10, y: 0, bulge: 0 },
      { x: 10, y: 10, bulge: -1 },
      { x: 0, y: 10 },
    ];
    const r = reversePolylineVertices(v, false);
    expect(r).toEqual([
      { x: 0, y: 10, bulge: 1 },
      { x: 10, y: 10, bulge: 0 },
      { x: 10, y: 0, bulge: -0.5 },
      { x: 0, y: 0 },
    ]);
    expect(reversePolylineVertices(r, false)).toEqual(v);
    expect(polylineLength(r, false)).toBeCloseTo(polylineLength(v, false), 10);
  });

  it('reversePolylineVertices keeps the same arcs (closed)', () => {
    const v: PolylineVertex[] = [
      { x: 0, y: 0, bulge: 0.2 },
      { x: 10, y: 0, bulge: -0.4 },
      { x: 5, y: 8, bulge: 0.9 },
    ];
    const r = reversePolylineVertices(v, true);
    expect(reversePolylineVertices(r, true)).toEqual(v);
    const mids = (p: PolylineVertex[]): Point2D[] =>
      decomposePolyline(p, true).map((pc) => {
        if (pc.kind !== 'arc') throw new Error('expected arc');
        return arcMidpoint(pc.arc);
      });
    const a = mids(v);
    const b = mids(r);
    for (const m of a) expect(b.some((q) => dist(m, q) < 1e-9)).toBe(true);
  });
});

describe('Elliptical arc and HELIX', () => {
  const el = { center: P(3, 4), rx: 5, ry: 2, rotation: 0.6 };
  const onEllipse = (p: Point2D): number => {
    const q = rotatePoint(p, el.center, -el.rotation);
    return ((q.x - 3) / 5) ** 2 + ((q.y - 4) / 2) ** 2;
  };

  it('full ellipse closes exactly', () => {
    const pts = sampleEllipticalArc(el, 100);
    expect(pts).toHaveLength(101);
    expect(pts[0]).toEqual(pts[100]);
    for (const p of pts) expect(onEllipse(p)).toBeCloseTo(1, 10);
  });

  it('partial arc has exact ends, also across angle 0', () => {
    const pts = sampleEllipticalArc({ ...el, rotation: 0, startAngle: 0, endAngle: Math.PI / 2 }, 10);
    expect(pts).toHaveLength(11);
    expectPt(pts[0], P(8, 4));
    expectPt(pts[10], P(3, 6));
    const wrap = sampleEllipticalArc({ ...el, rotation: 0, startAngle: 1.5 * Math.PI, endAngle: Math.PI / 2 }, 20);
    expectPt(wrap[0], P(3, 2));
    expectPt(wrap[10], P(8, 4));
    expectPt(wrap[20], P(3, 6));
    for (const p of sampleEllipticalArc({ ...el, startAngle: 1, endAngle: 4 }, 33)) {
      expect(onEllipse(p)).toBeCloseTo(1, 10);
    }
  });

  it('helix radius grows linearly with angle', () => {
    const c = P(1, 2);
    const pts = generateHelix2D(c, 2, 8, 3, true, 60);
    expect(pts).toHaveLength(181);
    pts.forEach((p, i) => expect(dist(p, c)).toBeCloseTo(2 + (6 * i) / 180, 9));
    expectPt(pts[0], P(3, 2));
    expectPt(pts[15], P(1, 2 + 2.5));
    expectPt(pts[180], P(9, 2));
    expectPt(generateHelix2D(c, 2, 8, 3, false, 60)[15], P(1, 2 - 2.5));
    const frac = generateHelix2D(c, 1, 1, 0.5);
    expectPt(frac[frac.length - 1], P(0, 2));
  });
});

describe('CIRCLE TTT', () => {
  const seg = (p1: Point2D, p2: Point2D): CurvePrimitive => ({ kind: 'segment', p1, p2 });
  const circ = (x: number, y: number, radius: number): CurvePrimitive => ({ kind: 'circle', center: P(x, y), radius });
  const tangencyError = (prim: CurvePrimitive, c: Circle2D): number => {
    if (prim.kind === 'circle' || prim.kind === 'arc') {
      const d = dist(prim.center, c.center);
      return Math.min(Math.abs(d - prim.radius - c.radius), Math.abs(d - Math.abs(prim.radius - c.radius)));
    }
    const o = prim.kind === 'segment' ? prim.p1 : prim.origin;
    const v = norm(prim.kind === 'segment' ? sub(prim.p2, prim.p1) : prim.dir);
    return Math.abs(Math.abs(cross(v, sub(c.center, o))) - c.radius);
  };
  const solve = (a: CurvePrimitive, b: CurvePrimitive, c: CurvePrimitive, hint?: Point2D): Circle2D => {
    const r = circleFromTTT(a, b, c, hint);
    if (!r) throw new Error('no TTT solution');
    for (const p of [a, b, c]) expect(tangencyError(p, r)).toBeLessThan(1e-8 * Math.max(1, r.radius));
    return r;
  };

  const s1 = seg(P(0, 0), P(4, 0));
  const s2 = seg(P(4, 0), P(0, 3));
  const s3 = seg(P(0, 3), P(0, 0));

  it('incircle of the 3-4-5 triangle has radius 1', () => {
    const c = solve(s1, s2, s3);
    expect(c.radius).toBeCloseTo(1, 12);
    expectPt(c.center, P(1, 1), 12);
  });

  it('hint selects the excircles (radii 2, 3 and 6)', () => {
    expect(solve(s1, s2, s3, P(1, 1)).radius).toBeCloseTo(1, 10);
    const e = solve(s1, s2, s3, P(6, 6));
    expect(e.radius).toBeCloseTo(6, 10);
    expectPt(e.center, P(6, 6));
    expect(solve(s1, s2, s3, P(3, -3)).radius).toBeCloseTo(3, 10);
    expect(solve(s1, s2, s3, P(-2, 2)).radius).toBeCloseTo(2, 10);
  });

  it('two parallel lines and a transversal; xlines and rays', () => {
    const c = solve(
      { kind: 'xline', origin: P(0, 0), dir: P(1, 0) },
      { kind: 'xline', origin: P(0, 4), dir: P(1, 0) },
      { kind: 'ray', origin: P(0, 0), dir: P(0, 1) },
      P(5, 2),
    );
    expect(c.radius).toBeCloseTo(2, 10);
    expectPt(c.center, P(2, 2));
  });

  it('returns null when there is no solution', () => {
    const par = (y: number): CurvePrimitive => seg(P(0, y), P(1, y));
    expect(circleFromTTT(par(0), par(1), par(2))).toBeNull();
    expect(circleFromTTT(seg(P(0, 0), P(0, 0)), s2, s3)).toBeNull();
    // Concurrent lines
    expect(circleFromTTT(seg(P(0, 0), P(1, 0)), seg(P(0, 0), P(0, 1)), seg(P(0, 0), P(1, 1)))).toBeNull();
    // Nested circles that never share a tangent circle
    expect(circleFromTTT(circ(0, 0, 1), circ(0, 0, 10), circ(30, 0, 1))).toBeNull();
  });

  it('two lines and a circle', () => {
    const l1 = seg(P(0, 0), P(20, 0));
    const l2 = seg(P(0, 0), P(0, 20));
    const c = solve(l1, l2, circ(10, 10, 3));
    // Inscribed in the corner, externally tangent: sqrt2 (10 - r) = r + 3
    const r = (10 * Math.SQRT2 - 3) / (1 + Math.SQRT2);
    expect(c.radius).toBeCloseTo(r, 9);
    expectPt(c.center, P(r, r));
  });

  it('line and two circles', () => {
    // Two unit circles standing on a line, touching each other: r = 1/4
    const c = solve(seg(P(-5, 0), P(5, 0)), circ(-1, 1, 1), circ(1, 1, 1), P(0, 0.2));
    expect(c.radius).toBeCloseTo(0.25, 8);
    expectPt(c.center, P(0, 0.25), 7);
  });

  it('three circles: inner and outer Soddy circles', () => {
    const t = regularPolygonVertices(P(50, -20), 3, 2 / Math.sqrt(3)); // mutually tangent unit circles
    const cs = t.map((p) => circ(p.x, p.y, 1));
    const inner = solve(cs[0], cs[1], cs[2]);
    expect(inner.radius).toBeCloseTo(2 / Math.sqrt(3) - 1, 7);
    expectPt(inner.center, P(50, -20), 7);

    const far = [circ(0, 0, 1), circ(8, 1, 2), circ(3, 7, 1.5)];
    expect(solve(far[0], far[1], far[2]).radius).toBeGreaterThan(0);
  });

  it('collinear and concentric circles, arcs', () => {
    solve(circ(0, 0, 1), circ(5, 0, 1), circ(10, 0, 2));
    const ring = solve(circ(0, 0, 10), circ(0, 0, 4), seg(P(-20, 0), P(20, 0)), P(0, 7));
    expect(ring.radius).toBeCloseTo(3, 9);
    const arc: CurvePrimitive = { kind: 'arc', center: P(0, 0), radius: 10, startAngle: 0, endAngle: Math.PI / 2 };
    const inArc = solve(arc, seg(P(0, 0), P(10, 0)), seg(P(0, 0), P(0, 10)));
    expect(inArc.radius).toBeCloseTo(10 / (1 + Math.SQRT2), 9);
    expectPt(inArc.center, P(inArc.radius, inArc.radius));
  });

  it('is stable for large coordinates and small sizes', () => {
    const mv = (s: CurvePrimitive, k: number, o: Point2D): CurvePrimitive => {
      if (s.kind !== 'segment') throw new Error('segment expected');
      return seg(P(s.p1.x * k + o.x, s.p1.y * k + o.y), P(s.p2.x * k + o.x, s.p2.y * k + o.y));
    };
    const o = P(600000, 6000000);
    const big = circleFromTTT(mv(s1, 10, o), mv(s2, 10, o), mv(s3, 10, o));
    expect(big?.radius).toBeCloseTo(10, 6);
    const tiny = circleFromTTT(mv(s1, 1e-3, P(0, 0)), mv(s2, 1e-3, P(0, 0)), mv(s3, 1e-3, P(0, 0)));
    expect(tiny?.radius).toBeCloseTo(1e-3, 12);
  });

  it('random mixed primitives are always truly tangent', () => {
    const rand = rng(4242);
    let solved = 0;
    /** Side of `p` (-1/+1) that `q` lies strictly on, or 0 when they meet. */
    const side = (p: CurvePrimitive, q: CurvePrimitive): number => {
      if (p.kind === 'segment') {
        if (q.kind !== 'circle') return 0;
        const d = cross(norm(sub(p.p2, p.p1)), sub(q.center, p.p1));
        return Math.abs(d) > q.radius ? Math.sign(d) : 0;
      }
      if (p.kind !== 'circle') return 0;
      if (q.kind === 'segment') return side(q, p) === 0 ? 0 : 1; // a line can only be outside a circle
      if (q.kind !== 'circle') return 0;
      const d = dist(p.center, q.center);
      if (d > p.radius + q.radius || d < q.radius - p.radius) return 1;
      return d < p.radius - q.radius ? -1 : 0;
    };
    const separates = (p: CurvePrimitive, q: CurvePrimitive, s: CurvePrimitive): boolean =>
      side(p, q) * side(p, s) === -1;
    for (let i = 0; i < 2000; i++) {
      const prim = (): CurvePrimitive =>
        rand() < 0.5
          ? seg(P(rand() * 100, rand() * 100), P(rand() * 100, rand() * 100))
          : circ(rand() * 100, rand() * 100, 1 + rand() * 20);
      const a = prim();
      const b = prim();
      const c = prim();
      const hint = P(rand() * 100, rand() * 100);
      const r = circleFromTTT(a, b, c, hint);
      // Apollonius: no solution exactly when one primitive separates the other two.
      expect(r === null).toBe(separates(a, b, c) || separates(b, a, c) || separates(c, a, b));
      if (!r) continue;
      solved++;
      for (const p of [a, b, c]) expect(tangencyError(p, r)).toBeLessThan(1e-5 * Math.max(1, r.radius));
    }
    expect(solved).toBeGreaterThan(1600);
  });
});

describe('ARC constructors', () => {
  const need = (a: Arc2D | null): Arc2D => {
    if (!a) throw new Error('arc expected');
    expect(a.clockwise).toBe(false);
    return a;
  };
  const sweepOf = (a: Arc2D): number => arcSweepCCW(a.startAngle, a.endAngle);

  it('Start-Center-End is CCW and uses the end direction only', () => {
    const a = need(arcFromStartCenterEnd(P(5, 0), P(0, 0), P(0, 99)));
    expect(a.radius).toBe(5);
    expect(sweepOf(a)).toBeCloseTo(Math.PI / 2, 12);
    expectPt(arcEndpoints(a).end, P(0, 5));
    expect(sweepOf(need(arcFromStartCenterEnd(P(5, 0), P(0, 0), P(0, -2))))).toBeCloseTo(1.5 * Math.PI, 12);
    expect(arcFromStartCenterEnd(P(1, 1), P(1, 1), P(2, 2))).toBeNull();
    expect(arcFromStartCenterEnd(P(5, 0), P(0, 0), P(9, 0))).toBeNull();
  });

  it('Start-Center-Angle handles both directions', () => {
    const a = need(arcFromStartCenterAngle(P(5, 0), P(0, 0), Math.PI / 3));
    expectPt(arcEndpoints(a).start, P(5, 0));
    expect(sweepOf(a)).toBeCloseTo(Math.PI / 3, 12);
    const cw = need(arcFromStartCenterAngle(P(5, 0), P(0, 0), -Math.PI / 2));
    expectPt(arcEndpoints(cw).end, P(5, 0));
    expectPt(arcEndpoints(cw).start, P(0, -5));
    expect(sweepOf(cw)).toBeCloseTo(Math.PI / 2, 12);
    expect(arcFromStartCenterAngle(P(5, 0), P(0, 0), 0)).toBeNull();
    expect(arcFromStartCenterAngle(P(5, 0), P(0, 0), TWO_PI)).toBeNull();
    expect(arcFromStartCenterAngle(P(5, 0), P(0, 0), NaN)).toBeNull();
  });

  it('Start-Center-Length: minor, major and semicircle', () => {
    const minor = need(arcFromStartCenterLength(P(5, 0), P(0, 0), 5));
    expect(sweepOf(minor)).toBeCloseTo(Math.PI / 3, 12);
    const { start, end } = arcEndpoints(minor);
    expect(dist(start, end)).toBeCloseTo(5, 12);
    const major = need(arcFromStartCenterLength(P(5, 0), P(0, 0), -5));
    expect(sweepOf(major)).toBeCloseTo((5 * Math.PI) / 3, 12);
    expectPt(arcEndpoints(major).start, P(5, 0));
    expect(arcLength(need(arcFromStartCenterLength(P(5, 0), P(0, 0), 10)))).toBeCloseTo(5 * Math.PI, 10);
    expect(arcFromStartCenterLength(P(5, 0), P(0, 0), 10.1)).toBeNull();
    expect(arcFromStartCenterLength(P(5, 0), P(0, 0), 0)).toBeNull();
    expect(arcFromStartCenterLength(P(0, 0), P(0, 0), 1)).toBeNull();
  });

  it('Start-End-Direction: quarter arcs both ways, semicircle and line', () => {
    const ccw = need(arcFromStartEndDirection(P(5, 0), P(0, 5), P(0, 3)));
    expectPt(ccw.center, P(0, 0));
    expect(ccw.radius).toBeCloseTo(5, 10);
    expectPt(arcEndpoints(ccw).start, P(5, 0));
    const cw = need(arcFromStartEndDirection(P(0, 5), P(5, 0), P(1, 0)));
    expectPt(cw.center, P(0, 0));
    expectPt(arcEndpoints(cw).start, P(5, 0));
    expectPt(arcEndpoints(cw).end, P(0, 5));
    const semi = need(arcFromStartEndDirection(P(0, 0), P(4, 0), P(0, 1)));
    expectPt(semi.center, P(2, 0));
    expectPt(arcMidpoint(semi), P(2, 2));
    const major = need(arcFromStartEndDirection(P(5, 0), P(0, -5), P(0, 1)));
    expectPt(major.center, P(0, 0));
    expect(sweepOf(major)).toBeCloseTo(1.5 * Math.PI, 10);
    expect(arcFromStartEndDirection(P(0, 0), P(4, 0), P(1, 0))).toBeNull();
    expect(arcFromStartEndDirection(P(0, 0), P(4, 0), P(-1, 0))).toBeNull();
    expect(arcFromStartEndDirection(P(0, 0), P(4, 0), P(0, 0))).toBeNull();
    expect(arcFromStartEndDirection(P(1, 1), P(1, 1), P(1, 0))).toBeNull();
  });

  it('random directions: passes both points and is tangent at start', () => {
    const rand = rng(99);
    for (let i = 0; i < 200; i++) {
      const s = P(rand() * 10, rand() * 10);
      const e = P(rand() * 10, rand() * 10);
      const ang = rand() * TWO_PI;
      const dir = P(Math.cos(ang), Math.sin(ang));
      const a = need(arcFromStartEndDirection(s, e, dir));
      const tol = 1e-6 * Math.max(1, a.radius);
      expect(Math.abs(dist(a.center, s) - a.radius)).toBeLessThan(tol);
      expect(Math.abs(dist(a.center, e) - a.radius)).toBeLessThan(tol);
      const radial = sub(s, a.center);
      expect(Math.abs(dot(radial, dir))).toBeLessThan(tol);
      // Moving from s along dir is CCW exactly when s is the arc's CCW start
      const startsAtS = dist(arcEndpoints(a).start, s) < dist(arcEndpoints(a).end, s);
      expect(cross(radial, dir) > 0).toBe(startsAtS);
    }
  });

  it('Continue is tangent to the previous curve', () => {
    const a = need(arcContinueFromTangent(P(10, 0), P(1, 0), P(15, 5)));
    expectPt(a.center, P(10, 5));
    expect(a.radius).toBeCloseTo(5, 10);
    expectPt(arcEndpoints(a).start, P(10, 0));
    expect(arcContinueFromTangent(P(10, 0), P(1, 0), P(20, 0))).toBeNull();
  });
});

describe('RECTANG and POLYGON Edge', () => {
  const pathArea = (v: PolylineVertex[]): number => {
    let area = polygonSignedArea(v);
    for (const pc of decomposePolyline(v, true)) {
      if (pc.kind !== 'arc') continue;
      const sweep = arcLength(pc.arc) / pc.arc.radius;
      const segArea = 0.5 * pc.arc.radius ** 2 * (sweep - Math.sin(sweep));
      area += pc.arc.clockwise ? -segArea : segArea;
    }
    return area;
  };

  it('plain rectangle', () => {
    expect(rectangAdvancedVertices(P(1, 2), 10, 5).map((v) => P(v.x, v.y))).toEqual(rect(1, 2, 10, 5));
  });

  it('chamfer', () => {
    const v = rectangAdvancedVertices(P(0, 0), 10, 6, { chamfer: 1 });
    expect(v).toHaveLength(8);
    expect(v.every((p) => p.bulge === 0)).toBe(true);
    expect(pathArea(v)).toBeCloseTo(60 - 4 * 0.5, 12);
    expect(v.map((p) => P(p.x, p.y))).toContainEqual(P(9, 0));
  });

  it('fillet has exact bulges, centers and area', () => {
    const v = rectangAdvancedVertices(P(0, 0), 10, 6, { fillet: 2 });
    expect(v).toHaveLength(8);
    const arcs = decomposePolyline(v, true).flatMap((pc) => (pc.kind === 'arc' ? [pc.arc] : []));
    expect(arcs).toHaveLength(4);
    for (const a of arcs) {
      expect(a.radius).toBeCloseTo(2, 12);
      expect(a.clockwise).toBe(false);
      expect(arcLength(a)).toBeCloseTo(Math.PI, 10);
    }
    expectPt(arcs[0].center, P(2, 2));
    expect(v[0].bulge).toBeCloseTo(Math.SQRT2 - 1, 14);
    expect(pathArea(v)).toBeCloseTo(60 - (4 - Math.PI) * 4, 10);
  });

  it('negative width flips orientation and bulge sign', () => {
    const v = rectangAdvancedVertices(P(0, 0), -10, 6, { fillet: 2 });
    expect(v[0].bulge).toBeLessThan(0);
    expect(pathArea(v)).toBeCloseTo(-(60 - (4 - Math.PI) * 4), 10);
    expect(Math.min(...v.map((p) => p.x))).toBeCloseTo(-10, 12);
  });

  it('full-side fillet drops zero-length edges; oversize is skipped', () => {
    const slot = rectangAdvancedVertices(P(0, 0), 10, 6, { fillet: 3 });
    expect(slot).toHaveLength(6);
    expect(pathArea(slot)).toBeCloseTo(24 + Math.PI * 9, 10);
    const disc = rectangAdvancedVertices(P(0, 0), 6, 6, { fillet: 3 });
    expect(disc).toHaveLength(4);
    expect(pathArea(disc)).toBeCloseTo(Math.PI * 9, 10);
    expect(rectangAdvancedVertices(P(0, 0), 10, 6, { fillet: 4 })).toHaveLength(4);
    expect(rectangAdvancedVertices(P(0, 0), 10, 6, { chamfer: 4 })).toHaveLength(4);
  });

  it('rotation about the first corner', () => {
    const v = rectangAdvancedVertices(P(1, 1), 10, 5, { rotationRad: Math.PI / 2 });
    expectPt(v[0], P(1, 1));
    expectPt(v[1], P(1, 11));
    expectPt(v[2], P(-4, 11));
    expectPt(v[3], P(-4, 1));
    const f = rectangAdvancedVertices(P(1, 1), 10, 6, { fillet: 2, rotationRad: 0.7 });
    expect(pathArea(f)).toBeCloseTo(60 - (4 - Math.PI) * 4, 10);
  });

  it('polygon from edge', () => {
    const sq = polygonFromEdge(P(0, 0), P(4, 0), 4);
    sq.forEach((p, i) => expectPt(p, rect(0, 0, 4, 4)[i]));
    const p1 = P(1, 2);
    const p2 = P(4, 6);
    for (const n of [3, 5, 6, 7, 12]) {
      const poly = polygonFromEdge(p1, p2, n);
      expect(poly).toHaveLength(n);
      expect(poly[0]).toEqual(p1);
      expect(poly[1]).toEqual(p2);
      poly.forEach((p, i) => expect(dist(p, poly[(i + 1) % n])).toBeCloseTo(5, 10));
      expect(polygonSignedArea(poly)).toBeCloseTo((n * 25) / (4 * Math.tan(Math.PI / n)), 9);
    }
    expect(polygonFromEdge(p1, p1, 5)).toEqual([]);
    expect(polygonFromEdge(p1, p2, 2)).toHaveLength(3);
  });
});
