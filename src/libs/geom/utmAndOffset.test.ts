import { describe, expect, it } from 'vitest';
import {
  bulgeToArc,
  circleFrom3Points,
  dist,
  intersectInfiniteLines,
  offsetPolyline,
  polygonCentroid,
  polygonSignedArea,
  rectangAdvancedVertices,
  trimSegmentByParams,
  type PolylineVertex,
} from './index';

describe('UTM / large-coordinate geometry precision', () => {
  const UTM_X = 500_000;
  const UTM_Y = 6_100_000;

  it('computes circleFrom3Points with sub-micrometer precision at UTM coordinates', () => {
    const cx = UTM_X + 12.345;
    const cy = UTM_Y + 67.89;
    const r = 15.25;
    const p1 = { x: cx + r, y: cy };
    const p2 = { x: cx, y: cy + r };
    const p3 = { x: cx - r * Math.SQRT1_2, y: cy - r * Math.SQRT1_2 };

    const c = circleFrom3Points(p1, p2, p3);
    expect(c).not.toBeNull();
    expect(c!.center.x).toBeCloseTo(cx, 6);
    expect(c!.center.y).toBeCloseTo(cy, 6);
    expect(c!.radius).toBeCloseTo(r, 6);
  });

  it('preserves polygonSignedArea sign and centroid accuracy at UTM coordinates', () => {
    const ccw = [
      { x: UTM_X, y: UTM_Y },
      { x: UTM_X + 10, y: UTM_Y },
      { x: UTM_X + 10, y: UTM_Y + 10 },
      { x: UTM_X, y: UTM_Y + 10 },
    ];
    expect(polygonSignedArea(ccw)).toBeCloseTo(100, 9);
    expect(polygonSignedArea([...ccw].reverse())).toBeCloseTo(-100, 9);

    const centroid = polygonCentroid(ccw);
    expect(centroid.x).toBeCloseTo(UTM_X + 5, 9);
    expect(centroid.y).toBeCloseTo(UTM_Y + 5, 9);

    // Even a tiny 0.01 x 0.01 parcel at (500000, 6100000) keeps exact signed area
    const tiny = [
      { x: UTM_X, y: UTM_Y },
      { x: UTM_X + 0.01, y: UTM_Y },
      { x: UTM_X + 0.01, y: UTM_Y + 0.01 },
      { x: UTM_X, y: UTM_Y + 0.01 },
    ];
    expect(polygonSignedArea(tiny)).toBeCloseTo(1e-4, 10);
  });

  it('intersects both micro-scale and 10 km UTM lines accurately without scale-dependent rejection', () => {
    // Micro-scale perpendicular segments (length 1e-4 -> raw cross = 1e-8, would fail unnormalized EPS if smaller)
    const micro = intersectInfiniteLines(
      { x: 0, y: 0 },
      { x: 1e-5, y: 0 },
      { x: 5e-6, y: -5e-6 },
      { x: 5e-6, y: 5e-6 },
    );
    expect(micro).not.toBeNull();
    expect(micro!.point.x).toBeCloseTo(5e-6, 10);
    expect(micro!.point.y).toBeCloseTo(0, 10);

    // Near-parallel 10 km lines (angle ~1e-13 rad) must still be treated as parallel
    const nearPar = intersectInfiniteLines(
      { x: UTM_X, y: UTM_Y },
      { x: UTM_X + 10_000_000, y: UTM_Y },
      { x: UTM_X, y: UTM_Y + 10 },
      { x: UTM_X + 10_000_000, y: UTM_Y + 10 + 1e-6 },
    );
    expect(nearPar).toBeNull();
  });

  it('trims near the endpoint of a 10 km segment (t = 5e-7 < 1e-5)', () => {
    const seg = { p1: { x: UTM_X, y: UTM_Y }, p2: { x: UTM_X + 10_000_000, y: UTM_Y } };
    const cutT = 5 / 10_000_000; // 5 units from p1
    const kept = trimSegmentByParams(seg, [cutT], cutT * 0.5);
    expect(kept).not.toBeNull();
    expect(kept!.length).toBe(1);
    expect(kept![0].p1.x).toBeCloseTo(UTM_X + 5, 5);
    expect(kept![0].p2.x).toBeCloseTo(UTM_X + 10_000_000, 5);
  });
});

describe('offsetPolyline with bulge arcs & UTM coordinates', () => {
  it('offsets a rounded rectangle outward and inward with exact concentric arc radii', () => {
    const rounded = rectangAdvancedVertices({ x: 0, y: 0 }, 100, 80, { fillet: 10 });

    // Outward offset by 5 -> corner fillet radii MUST become 15!
    const outward = offsetPolyline(rounded, true, 5, { x: -20, y: 40 });
    expect(outward).not.toBeNull();
    const outArcs = outward!
      .map((v, i) => (v.bulge ? bulgeToArc(v, outward![(i + 1) % outward!.length], v.bulge) : null))
      .filter((a): a is NonNullable<typeof a> => a !== null);
    expect(outArcs.length).toBe(4);
    for (const a of outArcs) {
      expect(a.radius).toBeCloseTo(15, 4);
    }

    // Inward offset by 4 -> corner fillet radii MUST become 6!
    const inward = offsetPolyline(rounded, true, 4, { x: 50, y: 40 });
    expect(inward).not.toBeNull();
    const inArcs = inward!
      .map((v, i) => (v.bulge ? bulgeToArc(v, inward![(i + 1) % inward!.length], v.bulge) : null))
      .filter((a): a is NonNullable<typeof a> => a !== null);
    expect(inArcs.length).toBe(4);
    for (const a of inArcs) {
      expect(a.radius).toBeCloseTo(6, 4);
    }
  });

  it('gracefully collapses interior corner fillets to sharp corners when inward offset exceeds fillet radius', () => {
    const rounded = rectangAdvancedVertices({ x: 0, y: 0 }, 100, 80, { fillet: 10 });
    const collapsedFillets = offsetPolyline(rounded, true, 15, { x: 50, y: 40 });
    expect(collapsedFillets).not.toBeNull();
    expect(collapsedFillets!.length).toBe(4);
    // Remaining inner rectangle should be 70 x 50 (area = 3500)
    expect(Math.abs(polygonSignedArea(collapsedFillets!))).toBeCloseTo(3500, 2);

    // Excessive inward offset (>= half height 40) must still return null cleanly
    expect(offsetPolyline(rounded, true, 45, { x: 50, y: 40 })).toBeNull();
  });

  it('offsets an open S-curve polyline with opposite CCW and CW bulges accurately', () => {
    // Two tangent semicircles of radius 10: CCW from (0,0)->(20,0), then CW from (20,0)->(40,0)
    const sCurve: PolylineVertex[] = [
      { x: 0, y: 0, bulge: 1 },
      { x: 20, y: 0, bulge: -1 },
      { x: 40, y: 0 },
    ];
    // Offset upward (left of travel at (10, -5) is inside first CCW arc center at (10,0)? Wait:
    // For (0,0)->(20,0) with bulge=+1, arc bows BELOW y=0 (center at (10,0), midpoint at (10,-10)).
    // Clicking at (10, -2) is inside the first CCW arc (rSide=2 < R=10 -> bestSign=+1, off=+2).
    // First arc (bulge > 0): newR = 10 - 2 = 8. Second arc (bulge < 0): newR = 10 + 2 = 12.
    const off = offsetPolyline(sCurve, false, 2, { x: 10, y: -2 });
    expect(off).not.toBeNull();
    expect(off!.length).toBe(3);
    const a1 = bulgeToArc(off![0], off![1], off![0].bulge ?? 0);
    const a2 = bulgeToArc(off![1], off![2], off![1].bulge ?? 0);
    expect(a1).not.toBeNull();
    expect(a2).not.toBeNull();
    expect(a1!.radius).toBeCloseTo(8, 4);
    expect(a2!.radius).toBeCloseTo(12, 4);
    expect(dist(a1!.center, { x: 10, y: 0 })).toBeLessThan(1e-4);
    expect(dist(a2!.center, { x: 30, y: 0 })).toBeLessThan(1e-4);
  });

  it('offsets straight closed rectangles accurately at UTM coordinates', () => {
    const ox = 500_000;
    const oy = 6_100_000;
    const rect: PolylineVertex[] = [
      { x: ox, y: oy },
      { x: ox + 20, y: oy },
      { x: ox + 20, y: oy + 10 },
      { x: ox, y: oy + 10 },
    ];
    const inward = offsetPolyline(rect, true, 2, { x: ox + 10, y: oy + 5 });
    expect(inward).not.toBeNull();
    expect(polygonSignedArea(inward!)).toBeCloseTo(16 * 6, 4);
  });

  it('returns null instead of fabricated geometry when a closed D-shape collapses inward', () => {
    // Bottom chord y=0 from (0,0) to (20,0), CCW semicircle top of R=10 (total height = 10)
    const dShape: PolylineVertex[] = [
      { x: 0, y: 0, bulge: 0 },
      { x: 20, y: 0, bulge: 1 },
    ];
    // Inward offset by 6 (> half-height 5): offset line at y=6 and circle (10,0) R=4 are disjoint -> MUST be null!
    expect(offsetPolyline(dShape, true, 6, { x: 10, y: 3 })).toBeNull();
    // Valid smaller inward offset by 2: offset line at y=2 and circle (10,0) R=8 intersect cleanly
    const okIn = offsetPolyline(dShape, true, 2, { x: 10, y: 3 });
    expect(okIn).not.toBeNull();
    expect(okIn![0].y).toBeCloseTo(2, 4);
    expect(okIn![1].y).toBeCloseTo(2, 4);
  });

  it('returns null when an open polyline terminal arc collapses, and supports >180deg arcs & micro-scale polylines', () => {
    // Open single semicircle R=5 offset inward by 6 -> terminal arc collapses -> null
    const openArc: PolylineVertex[] = [
      { x: 0, y: 0, bulge: 1 },
      { x: 10, y: 0 },
    ];
    expect(offsetPolyline(openArc, false, 6, { x: 5, y: -2 })).toBeNull();

    // >180deg arc (270deg CCW arc, bulge = tan(270/4) = tan(67.5deg) ~= 2.4142)
    const majorBulge = Math.tan((3 * Math.PI) / 8);
    const majorOpen: PolylineVertex[] = [
      { x: 10, y: 0, bulge: majorBulge },
      { x: 0, y: -10 },
    ];
    const majorOut = offsetPolyline(majorOpen, false, 2, { x: -15, y: 15 });
    expect(majorOut).not.toBeNull();
    const outArc = bulgeToArc(majorOut![0], majorOut![1], majorOut![0].bulge ?? 0);
    expect(outArc).not.toBeNull();
    expect(outArc!.radius).toBeCloseTo(12, 3);

    // Micro-scale closed square (1e-4 x 1e-4) offsets inward cleanly without failing dot-product threshold
    const microSquare: PolylineVertex[] = [
      { x: 0, y: 0 },
      { x: 1e-4, y: 0 },
      { x: 1e-4, y: 1e-4 },
      { x: 0, y: 1e-4 },
    ];
    const microIn = offsetPolyline(microSquare, true, 1e-5, { x: 5e-5, y: 5e-5 });
    expect(microIn).not.toBeNull();
    expect(polygonSignedArea(microIn!)).toBeCloseTo(8e-5 * 8e-5, 14);
  });

  it('drops repeated/zero-length vertices cleanly in straight-line offset without spikes or un-offset corners', () => {
    // Closed rectangle with repeated closing vertex (common in DXF/DWG imports)
    const closedDup: PolylineVertex[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ];
    const offClosed = offsetPolyline(closedDup, true, 1, { x: 5, y: 5 });
    expect(offClosed).not.toBeNull();
    expect(offClosed!.length).toBe(4);
    expect(polygonSignedArea(offClosed!)).toBeCloseTo(64, 6);
    for (const v of offClosed!) {
      expect(v.x).toBeGreaterThanOrEqual(1 - 1e-6);
      expect(v.x).toBeLessThanOrEqual(9 + 1e-6);
      expect(v.y).toBeGreaterThanOrEqual(1 - 1e-6);
      expect(v.y).toBeLessThanOrEqual(9 + 1e-6);
    }

    // Open L-polyline with consecutive duplicate middle vertex
    const openDup: PolylineVertex[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    const offOpen = offsetPolyline(openDup, false, 1, { x: 5, y: 5 });
    expect(offOpen).not.toBeNull();
    expect(offOpen!.length).toBe(3);
    expect(dist(offOpen![0], { x: 0, y: 1 })).toBeLessThan(1e-6);
    expect(dist(offOpen![1], { x: 9, y: 1 })).toBeLessThan(1e-6);
    expect(dist(offOpen![2], { x: 9, y: 10 })).toBeLessThan(1e-6);
  });
});
