import { describe, expect, it } from 'vitest';
import { ARC_AREA_FACIT, ELLIPSE_FACIT, nurbsCircle } from '../../../test-lab/fixtures/arc-area-facit.mjs';
import { bulgeToArc, polygonSignedArea, sampleArc, sampleSpline } from './curves';
import { sampleNurbsCurve } from './curves2d';
import {
  SPLINE_MEASURE_TOLERANCE,
  bulgeArcLength,
  bulgeSegmentArea,
  ellipseExactPerimeter,
  ellipticalArcLength,
  exactLoopBuilder,
  exactLoopLength,
  exactLoopSignedArea,
  measureSampledCurve,
  polylineExactLength,
  polylineSignedArea,
  tagExactLoop,
} from './exactMeasure';
import type { Point2D, PolylineVertex } from './types';

const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

/** Very fine samples of a polyline with bulges (reference for the self-crossing case). */
function denseSamples(vertices: readonly PolylineVertex[], perArc = 20000): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const arc = a.bulge ? bulgeToArc(a, b, a.bulge) : null;
    out.push({ x: a.x, y: a.y });
    if (!arc) continue;
    const sweep = 4 * Math.atan(a.bulge!); // signed
    const start = Math.atan2(a.y - arc.center.y, a.x - arc.center.x);
    for (let k = 1; k < perArc; k++) {
      const t = start + (sweep * k) / perArc;
      out.push({ x: arc.center.x + arc.radius * Math.cos(t), y: arc.center.y + arc.radius * Math.sin(t) });
    }
  }
  return out;
}

describe('bulge segment: exact formula', () => {
  it('a half circle over chord 2R is πR²/2, length πR', () => {
    expect(rel(bulgeSegmentArea(2000, 1), (Math.PI * 1e6) / 2)).toBeLessThan(1e-15);
    expect(rel(bulgeSegmentArea(2000, -1), (-Math.PI * 1e6) / 2)).toBeLessThan(1e-15);
    expect(rel(bulgeArcLength(2000, 1), Math.PI * 1000)).toBeLessThan(1e-15);
  });

  it('very small bulges: no cancellation (c²b/3 for b → 0)', () => {
    for (const b of [1e-3, 1e-6, 1e-9, 1e-12]) {
      expect(rel(bulgeSegmentArea(1000, b), (1e6 * b) / 3)).toBeLessThan(b * b * 2 + 1e-14);
    }
    expect(bulgeArcLength(1000, 1e-14)).toBe(1000);
  });

  it('straight segments and degenerate chords add nothing', () => {
    expect(bulgeSegmentArea(1000, 0)).toBe(0);
    expect(bulgeSegmentArea(0, 1)).toBe(0);
    expect(bulgeSegmentArea(1000, Number.NaN)).toBe(0);
  });
});

describe('the answer list: polylineSignedArea and polylineExactLength', () => {
  it.each(Object.entries(ARC_AREA_FACIT))('%s', (_name, c) => {
    const signed = polylineSignedArea(c.vertices, true);
    expect(Math.sign(signed)).toBe(c.signed);
    expect(rel(Math.abs(signed), c.area)).toBeLessThan(1e-12);
    expect(rel(polylineExactLength(c.vertices, true), c.perimeter)).toBeLessThan(1e-12);
  });

  it('a circle of two half arcs equals a CIRCLE to 1e-15', () => {
    expect(rel(polylineSignedArea(ARC_AREA_FACIT.halfCircles.vertices), Math.PI * 1e6)).toBeLessThan(1e-15);
  });

  it('a self-crossing outline keeps its old meaning (signed sum of the lobes), only exact', () => {
    // A figure of eight: two half-arc lobes, crossing at the middle.
    const eight: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 1000, y: 1000 }, { x: 1000, y: 0, bulge: 0.6 }, { x: 0, y: 1000, bulge: -0.4 },
    ];
    const exact = polylineSignedArea(eight);
    const fine = polygonSignedArea(denseSamples(eight));
    expect(Math.abs(exact - fine)).toBeLessThan(1e-3);
  });
});

describe('ellipse', () => {
  it('perimeter by the arithmetic-geometric mean (exact to 1e-15)', () => {
    expect(rel(ellipseExactPerimeter(ELLIPSE_FACIT.rx, ELLIPSE_FACIT.ry), ELLIPSE_FACIT.perimeter)).toBeLessThan(1e-15);
    expect(rel(ellipseExactPerimeter(5, 5), 10 * Math.PI)).toBeLessThan(1e-15);
    expect(ellipseExactPerimeter(1, 0)).toBe(4);
    // Very flat: 1000 × 1. Reference 4000.0155881046882446 (40-digit decimal evaluation; the asymptote
    // 4a + 2(b²/a)(ln(4a/b) − ½) = 4000.01559 agrees).
    expect(rel(ellipseExactPerimeter(1000, 1), 4000.0155881046882446)).toBeLessThan(1e-14);
  });

  it('elliptical arc length (quadrature to 1e-13)', () => {
    expect(rel(ellipticalArcLength(2000, 1000, 0, Math.PI / 2), ELLIPSE_FACIT.perimeter / 4)).toBeLessThan(1e-13);
    expect(rel(ellipticalArcLength(2000, 1000, 0, 2 * Math.PI), ELLIPSE_FACIT.perimeter)).toBeLessThan(1e-13);
    expect(rel(ellipticalArcLength(3, 3, 0.2, 1.2), 3)).toBeLessThan(1e-15);
  });
});

describe('splines: refined to a stated tolerance, independent of zoom', () => {
  it('a NURBS circle is measured within SPLINE_MEASURE_TOLERANCE', () => {
    const c = nurbsCircle(1000);
    const m = measureSampledCurve((k) => sampleNurbsCurve(c.points, c.degree, c.knots, c.weights, false, k), true);
    expect(rel(Math.abs(m.signedArea), c.area)).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
    expect(rel(m.length, c.perimeter)).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
    expect(m.error).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
  });

  it('scaling the curve scales the result exactly (no screen size enters)', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 10 }, { x: 60, y: 50 }, { x: 10, y: 70 }];
    const a = measureSampledCurve((k) => sampleSpline(pts, true, k), true);
    const big = pts.map((p) => ({ x: p.x * 1000, y: p.y * 1000 }));
    const b = measureSampledCurve((k) => sampleSpline(big, true, k), true);
    expect(rel(b.signedArea, a.signedArea * 1e6)).toBeLessThan(1e-12);
    expect(rel(b.length, a.length * 1e3)).toBeLessThan(1e-12);
    expect(a.error).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
  });

  it('the result is within the tolerance of a far finer reference (open and closed, uneven shape)', () => {
    const pts = [{ x: 0, y: 0 }, { x: 400, y: 900 }, { x: 600, y: -50 }, { x: 1300, y: 700 }, { x: 900, y: 1500 }, { x: -200, y: 1100 }];
    for (const closed of [false, true]) {
      const m = measureSampledCurve((k) => sampleSpline(pts, closed, k), closed);
      const ref = measureSampledCurve((k) => sampleSpline(pts, closed, k), closed, 4096, 1 << 16, 1 << 22);
      expect(rel(m.length, ref.length)).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
      if (closed) expect(rel(m.signedArea, ref.signedArea)).toBeLessThan(SPLINE_MEASURE_TOLERANCE);
    }
  });
});

describe('exact-area tags on sampled fill loops', () => {
  const circleLoop = (r: number, n = 64): Point2D[] =>
    Array.from({ length: n }, (_, i) => ({ x: r * Math.cos((2 * Math.PI * i) / n), y: r * Math.sin((2 * Math.PI * i) / n) }));
  const loop = circleLoop(1000);
  const tag = tagExactLoop(loop, Math.PI * 1e6, 2 * Math.PI * 1000)!;

  it('gives the exact area and length', () => {
    expect(rel(exactLoopSignedArea(loop, tag), Math.PI * 1e6)).toBeLessThan(1e-14);
    expect(rel(exactLoopLength(loop, tag), 2 * Math.PI * 1000)).toBeLessThan(1e-14);
  });

  it('survives any affine map for the area (shear and non-uniform scale too)', () => {
    const map = (p: Point2D) => ({ x: 3 * p.x + 0.5 * p.y + 1e7, y: -0.2 * p.x + 2 * p.y - 4e6 });
    const det = 3 * 2 - 0.5 * -0.2;
    const moved = loop.map(map);
    expect(rel(exactLoopSignedArea(moved, tag), Math.PI * 1e6 * det)).toBeLessThan(1e-9);
    // Length is not kept by a non-uniform scale: the samples' own length is given instead.
    expect(exactLoopLength(moved, tag)).toBeCloseTo(moved.reduce((s, p, i) => s + Math.hypot(moved[(i + 1) % 64].x - p.x, moved[(i + 1) % 64].y - p.y), 0), 6);
  });

  it('keeps the length under moves, rotations, mirroring and uniform scaling', () => {
    const c = Math.cos(1.1), s = Math.sin(1.1);
    const moved = loop.map((p) => ({ x: -(2 * (c * p.x - s * p.y)) + 50, y: 2 * (s * p.x + c * p.y) - 7 }));
    expect(rel(Math.abs(exactLoopSignedArea(moved, tag)), 4 * Math.PI * 1e6)).toBeLessThan(1e-12);
    expect(rel(exactLoopLength(moved, tag), 4 * Math.PI * 1000)).toBeLessThan(1e-12);
  });

  it('falls back to the samples when the points were edited', () => {
    const edited = loop.map((p) => ({ ...p }));
    edited[21] = { x: edited[21].x * 1.2, y: edited[21].y * 1.2 };
    expect(exactLoopSignedArea(edited, tag)).toBe(polygonSignedArea(edited));
    const fewer = loop.slice(0, 63);
    expect(exactLoopSignedArea(fewer, tag)).toBe(polygonSignedArea(fewer));
  });

  it('ignores a damaged tag from a file', () => {
    for (const bad of [{ ...tag, r: 1e300 }, { ...tag, f: [1] }, 'x', 5, null]) {
      expect(exactLoopSignedArea(loop, bad as never)).toBe(polygonSignedArea(loop));
    }
  });

  it('refuses a value that is not the samples’ own outline', () => {
    expect(tagExactLoop(loop, 3 * Math.PI * 1e6)).toBeNull();
    expect(tagExactLoop(loop.slice(0, 2), 1)).toBeNull();
  });

  it('builder: a circle of two arc edges and a bulge edge', () => {
    const b = exactLoopBuilder();
    const top = sampleArc({ center: { x: 0, y: 0 }, radius: 200, startAngle: 0, endAngle: Math.PI, clockwise: false }, undefined, 32);
    const bottom = sampleArc({ center: { x: 0, y: 0 }, radius: 200, startAngle: Math.PI, endAngle: 0, clockwise: false }, undefined, 32);
    b.arc({ x: 0, y: 0 }, 200, top);
    b.arc({ x: 0, y: 0 }, 200, bottom);
    const pts = [...top, ...bottom.slice(1, -1)];
    const t = b.tag(pts)!;
    expect(rel(exactLoopSignedArea(pts, t), Math.PI * 40000)).toBeLessThan(1e-12);
    expect(rel(exactLoopLength(pts, t), 2 * Math.PI * 200)).toBeLessThan(1e-12);
    expect(exactLoopBuilder().tag(pts)).toBeNull();
  });
});
