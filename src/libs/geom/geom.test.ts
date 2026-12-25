import { describe, expect, it } from 'vitest';
import {
  arcFrom3Points,
  arcFromStartEndRadius,
  arcToBulge,
  bulgeToArc,
  circleFrom3Points,
  circleFromTTR,
  computeChamferLines,
  computeFilletLines,
  computeMLineOutlines,
  dist,
  extendSegmentByParams,
  filletPolylineVertices,
  generateHatchSegments,
  intersectCircleCircle,
  intersectSegmentCircle,
  intersectSegments,
  mergeCollinearSegments,
  offsetPolyline,
  offsetSegment,
  pointInPolygon,
  polygonArea,
  regularPolygonVertices,
  sampleAlongPrimitives,
  sampleSpline,
  traceEnclosedCycle,
  trimCircleByAngles,
  trimSegmentByParams,
} from './index';

describe('@free2dcad/geom — 2D CAD Geometry Kernel', () => {
  it('intersects segments accurately', () => {
    const hit = intersectSegments({ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 100, y: 0 });
    expect(hit).not.toBeNull();
    expect(hit!.point.x).toBeCloseTo(50, 6);
    expect(hit!.point.y).toBeCloseTo(50, 6);

    const miss = intersectSegments({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 });
    expect(miss).toBeNull();
  });

  it('intersects segment-circle and circle-circle accurately', () => {
    const sc = intersectSegmentCircle({ x: -20, y: 0 }, { x: 20, y: 0 }, { center: { x: 0, y: 0 }, radius: 10 });
    expect(sc).toHaveLength(2);
    expect(sc[0].point.x).toBeCloseTo(-10, 6);
    expect(sc[1].point.x).toBeCloseTo(10, 6);

    const cc = intersectCircleCircle({ center: { x: 0, y: 0 }, radius: 10 }, { center: { x: 10, y: 0 }, radius: 10 });
    expect(cc).toHaveLength(2);
    expect(cc[0].x).toBeCloseTo(5, 6);
    expect(Math.abs(cc[0].y)).toBeCloseTo(Math.sqrt(75), 5);
  });

  it('converts bulge <-> arc cleanly', () => {
    // Bulge = 1 means 180° semicircle CCW
    const arc = bulgeToArc({ x: 0, y: 0 }, { x: 20, y: 0 }, 1);
    expect(arc).not.toBeNull();
    expect(arc!.center.x).toBeCloseTo(10, 5);
    expect(arc!.center.y).toBeCloseTo(0, 5);
    expect(arc!.radius).toBeCloseTo(10, 5);
    const back = arcToBulge(arc!.startAngle, arc!.endAngle, arc!.clockwise);
    expect(back).toBeCloseTo(1, 5);
  });

  it('constructs 3-point circle and 3-point arc accurately', () => {
    const c = circleFrom3Points({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 });
    expect(c).not.toBeNull();
    expect(c!.center.x).toBeCloseTo(0, 5);
    expect(c!.center.y).toBeCloseTo(0, 5);
    expect(c!.radius).toBeCloseTo(10, 5);

    const a = arcFrom3Points({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 });
    expect(a).not.toBeNull();
    expect(a!.radius).toBeCloseTo(10, 5);
  });

  it('computes FILLET tangent arc and R=0 sharp corner', () => {
    const s1 = { p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const s2 = { p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } };
    const res = computeFilletLines(s1, s2, 20, { x: 30, y: 0 }, { x: 100, y: 70 });
    expect(res).not.toBeNull();
    expect(res!.arc).not.toBeNull();
    expect(res!.arc!.radius).toBeCloseTo(20, 5);
    expect(res!.arc!.center.x).toBeCloseTo(80, 5);
    expect(res!.arc!.center.y).toBeCloseTo(20, 5);
    expect(res!.seg1.p2.x).toBeCloseTo(80, 5);
    expect(res!.seg2.p2.y).toBeCloseTo(20, 5);

    // Sharp corner join (R=0)
    const sharp = computeFilletLines(
      { p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
      { p1: { x: 100, y: 40 }, p2: { x: 100, y: 100 } },
      0,
      { x: 20, y: 0 },
      { x: 100, y: 80 },
    );
    expect(sharp).not.toBeNull();
    expect(sharp!.arc).toBeNull();
    expect(sharp!.seg1.p2).toEqual({ x: 100, y: 0 });
    expect(sharp!.seg2.p2).toEqual({ x: 100, y: 0 });
  });

  it('computes CHAMFER bevel cut cleanly', () => {
    const s1 = { p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const s2 = { p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } };
    const ch = computeChamferLines(s1, s2, 15, 25, { x: 30, y: 0 }, { x: 100, y: 70 });
    expect(ch).not.toBeNull();
    expect(ch!.chamferLine).not.toBeNull();
    expect(ch!.chamferLine!.p1.x).toBeCloseTo(85, 5);
    expect(ch!.chamferLine!.p2.y).toBeCloseTo(25, 5);
  });

  it('computes OFFSET for segments and closed polylines', () => {
    const off = offsetSegment({ p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }, 15, { x: 50, y: 30 });
    expect(off.p1.y).toBeCloseTo(15, 5);
    expect(off.p2.y).toBeCloseTo(15, 5);

    const square = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const inset = offsetPolyline(square, true, 10, { x: 50, y: 50 });
    expect(inset).not.toBeNull();
    expect(polygonArea(inset!)).toBeCloseTo(80 * 80, 3);
  });

  it('trims segments & circles and extends segments', () => {
    const rem = trimSegmentByParams({ p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }, [0.25, 0.75], 0.5);
    expect(rem).toHaveLength(2);
    expect(rem![0].p2.x).toBeCloseTo(25, 5);
    expect(rem![1].p1.x).toBeCloseTo(75, 5);

    const arc = trimCircleByAngles({ center: { x: 0, y: 0 }, radius: 10 }, [0, Math.PI * 0.5], Math.PI * 0.25);
    expect(arc).not.toBeNull();
    expect(arc!.startAngle).toBeCloseTo(Math.PI * 0.5, 5);
    expect(arc!.endAngle).toBeCloseTo(0, 5);

    const ext = extendSegmentByParams({ p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } }, 2, [2.0, 3.0]);
    expect(ext).not.toBeNull();
    expect(ext!.p2.x).toBeCloseTo(100, 5);
  });

  it('generates scanline hatch patterns with island holes (even-odd rule)', () => {
    const outer = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const hole = [
      { x: 30, y: 30 },
      { x: 70, y: 30 },
      { x: 70, y: 70 },
      { x: 30, y: 70 },
    ];
    const segs = generateHatchSegments([outer, hole], 'ANSI31', 0, 2);
    expect(segs.length).toBeGreaterThan(10);
    // Verify no segment midpoint lies strictly inside the hole!
    for (const s of segs) {
      const mid = { x: (s.p1.x + s.p2.x) * 0.5, y: (s.p1.y + s.p2.y) * 0.5 };
      expect(pointInPolygon(mid, hole)).toBe(false);
    }
  });

  it('evaluates regular polygons and Catmull-Rom splines', () => {
    const hex = regularPolygonVertices({ x: 0, y: 0 }, 6, 10, 0, false);
    expect(hex).toHaveLength(6);
    expect(dist(hex[0], { x: 0, y: 0 })).toBeCloseTo(10, 5);

    const sp = sampleSpline([{ x: 0, y: 0 }, { x: 20, y: 30 }, { x: 60, y: 10 }, { x: 100, y: 40 }], false, 8);
    expect(sp.length).toBeGreaterThan(20);
    expect(sp[0]).toEqual({ x: 0, y: 0 });
    expect(sp[sp.length - 1]).toEqual({ x: 100, y: 40 });
  });

  it('solves CIRCLE TTR, ARC SER, Polyline Fillet, MLINE outlines, Path Sampling & Collinear Merge', () => {
    // ARC Start-End-Radius
    const ser = arcFromStartEndRadius({ x: 0, y: 0 }, { x: 20, y: 0 }, 10);
    expect(ser).not.toBeNull();
    expect(ser!.center.x).toBeCloseTo(10, 5);
    expect(ser!.center.y).toBeCloseTo(0, 5);
    expect(ser!.radius).toBeCloseTo(10, 5);

    // CIRCLE TTR between two perpendicular lines
    const ttr = circleFromTTR(
      { kind: 'segment', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { kind: 'segment', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
      15,
      { x: 20, y: 0 },
      { x: 0, y: 20 },
    );
    expect(ttr).not.toBeNull();
    expect(ttr!.center.x).toBeCloseTo(15, 5);
    expect(ttr!.center.y).toBeCloseTo(15, 5);
    expect(ttr!.radius).toBeCloseTo(15, 5);

    // CIRCLE TTR between two circles selects by tangent-point distance to user clicks
    const ttrHubs = circleFromTTR(
      { kind: 'circle', center: { x: 0, y: 0 }, radius: 20 },
      { kind: 'circle', center: { x: 120, y: 30 }, radius: 12 },
      60,
      { x: 0, y: 20 },
      { x: 120, y: 42 },
    );
    expect(ttrHubs).not.toBeNull();
    expect(ttrHubs!.center.x).toBeCloseTo(54.078228, 4);
    expect(ttrHubs!.center.y).toBeCloseTo(58.953755, 4);
    expect(ttrHubs!.radius).toBeCloseTo(60, 5);

    // FILLET Polyline corners into bulges
    const sq = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const filleted = filletPolylineVertices(sq, true, 10);
    expect(filleted.length).toBe(8);
    expect(filleted.filter((v) => Math.abs(v.bulge ?? 0) > 0.1).length).toBe(4);

    // MLINE outlines
    const ml = computeMLineOutlines(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      20,
      'zero',
      false,
    );
    expect(ml.left).toHaveLength(3);
    expect(ml.right).toHaveLength(3);
    expect(ml.left[0].y).toBeCloseTo(10, 5);
    expect(ml.right[0].y).toBeCloseTo(-10, 5);
    expect(ml.left[1].x).toBeCloseTo(90, 5);
    expect(ml.left[1].y).toBeCloseTo(10, 5);
    expect(ml.right[1].x).toBeCloseTo(110, 5);
    expect(ml.right[1].y).toBeCloseTo(-10, 5);

    // Path sampling
    const samples = sampleAlongPrimitives([{ kind: 'segment', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }], 'count', 5);
    expect(samples).toHaveLength(5);
    expect(samples[2].point.x).toBeCloseTo(50, 5);

    // Collinear merge
    const merged = mergeCollinearSegments(
      { p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
      { p1: { x: 40, y: 0 }, p2: { x: 100, y: 0 } },
    );
    expect(merged).not.toBeNull();
    expect(merged!.p1.x).toBeCloseTo(0, 5);
    expect(merged!.p2.x).toBeCloseTo(100, 5);
  });

  it('traces minimal enclosed planar-graph cycle for BOUNDARY & multi-line HATCH', () => {
    // 4 overlapping lines forming a tic-tac-toe center square [0,100] x [0,100] with overhanging spurs!
    const segs = [
      { kind: 'segment' as const, p1: { x: -30, y: 0 }, p2: { x: 130, y: 0 } },
      { kind: 'segment' as const, p1: { x: -30, y: 100 }, p2: { x: 130, y: 100 } },
      { kind: 'segment' as const, p1: { x: 0, y: -30 }, p2: { x: 0, y: 130 } },
      { kind: 'segment' as const, p1: { x: 100, y: -30 }, p2: { x: 100, y: 130 } },
    ];
    const loop = traceEnclosedCycle(segs, { x: 50, y: 50 });
    expect(loop).not.toBeNull();
    expect(loop!.length).toBe(4);
    expect(polygonArea(loop!)).toBeCloseTo(10000, 1);

    // Clicking outside should return null
    expect(traceEnclosedCycle(segs, { x: 200, y: 200 })).toBeNull();
  });
});
