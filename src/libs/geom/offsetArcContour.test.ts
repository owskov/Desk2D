import { describe, expect, it } from 'vitest';
import {
  bulgeToArc,
  closestPointOnArc,
  decomposePolyline,
  dist,
  distPointToSegment,
  offsetPolylineDetailed,
  polylineSignedArea,
  samplePolyline,
  type Point2D,
  type PolylineVertex,
} from './index';

function polyMetrics(verts: readonly PolylineVertex[], closed: boolean): {
  area: number;
  len: number;
  arcCount: number;
  radii: number[];
} {
  const n = verts.length;
  const edges = closed ? n : n - 1;
  let len = 0;
  const radii: number[] = [];
  for (let i = 0; i < edges; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) >= 1e-7) {
      const arc = bulgeToArc(a, b, bu);
      if (arc) {
        const sweep = 4 * Math.atan(Math.abs(bu));
        len += arc.radius * sweep;
        radii.push(arc.radius);
        continue;
      }
    }
    len += dist(a, b);
  }
  radii.sort((x, y) => x - y);
  return {
    area: closed ? Math.abs(polylineSignedArea(verts, true)) : 0,
    len,
    arcCount: radii.length,
    radii,
  };
}

function segsCrossStrict(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, eps = 1e-6): boolean {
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

/** Exact analytic distance from point `p` to a decomposed polyline (lines + true arcs). */
function exactDistPointToPolyline(p: Point2D, srcVerts: readonly PolylineVertex[], closed: boolean): number {
  const pieces = decomposePolyline(srcVerts, closed);
  let best = Infinity;
  for (const pc of pieces) {
    if (pc.kind === 'line') {
      const d = distPointToSegment(p, pc.p1, pc.p2);
      if (d < best) best = d;
    } else {
      const d = closestPointOnArc(p, pc.arc).dist;
      if (d < best) best = d;
    }
  }
  return best;
}

/** Dense sample points along every straight and arc segment of a polyline (including midpoints). */
function sampleDensePoints(verts: readonly PolylineVertex[], closed: boolean, stepsPerPiece = 16): Point2D[] {
  const pieces = decomposePolyline(verts, closed);
  const pts: Point2D[] = [];
  for (const pc of pieces) {
    if (pc.kind === 'line') {
      for (let k = 0; k <= stepsPerPiece; k++) {
        const t = k / stepsPerPiece;
        pts.push({ x: pc.p1.x + (pc.p2.x - pc.p1.x) * t, y: pc.p1.y + (pc.p2.y - pc.p1.y) * t });
      }
    } else {
      const { center, radius, startAngle, endAngle, clockwise } = pc.arc;
      let sweep = clockwise ? startAngle - endAngle : endAngle - startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      const dir = clockwise ? -1 : 1;
      for (let k = 0; k <= stepsPerPiece; k++) {
        const ang = startAngle + dir * ((sweep * k) / stepsPerPiece);
        pts.push({ x: center.x + radius * Math.cos(ang), y: center.y + radius * Math.sin(ang) });
      }
    }
  }
  return pts;
}

interface ShapeDef {
  name: string;
  vertices: PolylineVertex[];
  closed: boolean;
  sideIn: Point2D;
  sideOut: Point2D;
}

interface FacitRow {
  name: string;
  side: 'IN' | 'OUT';
  d: number;
  parts: number;
  area: number;
  len: number;
  radii: number[];
}

const SHAPES: Record<string, ShapeDef> = {
  notchR10: {
    name: 'notchR10',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60, bulge: -1 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ],
  },
  domeR10: {
    name: 'domeR10',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60, bulge: 1 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ],
  },
  shallowNotch: {
    name: 'shallowNotch',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60, bulge: -0.5 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ],
  },
  shallowDome: {
    name: 'shallowDome',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60, bulge: 0.5 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ],
  },
  deepArcNotch: {
    name: 'deepArcNotch',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 58.66025404, y: 60, bulge: -1.7320508076 }, { x: 41.33974596, y: 60 }, { x: 0, y: 60 },
    ],
  },
  openCollinearNotch: {
    name: 'openCollinearNotch',
    closed: false,
    sideIn: { x: 45, y: 20 },
    sideOut: { x: 45, y: -20 },
    vertices: [
      { x: 0, y: 0 }, { x: 40, y: 0, bulge: -1 }, { x: 50, y: 0 }, { x: 90, y: 0 },
    ],
  },
  openFirstArc: {
    name: 'openFirstArc',
    closed: false,
    sideIn: { x: 25, y: 20 },
    sideOut: { x: 25, y: -20 },
    vertices: [
      { x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }, { x: 40, y: 0 },
    ],
  },
  openLastArc: {
    name: 'openLastArc',
    closed: false,
    sideIn: { x: 15, y: 20 },
    sideOut: { x: 15, y: -20 },
    vertices: [
      { x: 0, y: 0 }, { x: 30, y: 0, bulge: 1 }, { x: 40, y: 0 },
    ],
  },
  multiArcWave: {
    name: 'multiArcWave',
    closed: false,
    sideIn: { x: 10, y: 30 },
    sideOut: { x: 10, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 20, y: 0, bulge: 1 }, { x: 40, y: 0, bulge: -1 },
      { x: 52, y: 0, bulge: 1 }, { x: 72, y: 0 }, { x: 92, y: 0 },
    ],
  },
  nestedArcPlate: {
    name: 'nestedArcPlate',
    closed: true,
    sideIn: { x: 60, y: 20 },
    sideOut: { x: 60, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 },
      { x: 85, y: 80, bulge: 0.4142135624 }, { x: 80, y: 75 }, { x: 80, y: 70 },
      { x: 70, y: 70, bulge: -1 }, { x: 50, y: 70 }, { x: 40, y: 70 },
      { x: 40, y: 75, bulge: 0.4142135624 }, { x: 35, y: 80 }, { x: 0, y: 80 },
    ],
  },
  microArcPlate: {
    name: 'microArcPlate',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 50.2, y: 60, bulge: -1 }, { x: 49.8, y: 60 }, { x: 0, y: 60 },
    ],
  },
  nearStraightArcPlate: {
    name: 'nearStraightArcPlate',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60, bulge: -0.01 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ],
  },
  angledArcCorner: {
    name: 'angledArcCorner',
    closed: true,
    sideIn: { x: 50, y: 30 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50, bulge: -0.4142135624 },
      { x: 90, y: 60 }, { x: 0, y: 60 },
    ],
  },
  doubleOppositeNotch: {
    name: 'doubleOppositeNotch',
    closed: true,
    sideIn: { x: 20, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 40, y: 0, bulge: -1 }, { x: 60, y: 0 }, { x: 100, y: 0 },
      { x: 100, y: 40 }, { x: 60, y: 40, bulge: -1 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ],
  },
  scallopPlate: {
    name: 'scallopPlate',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 70, y: 60, bulge: -1 }, { x: 50, y: 60, bulge: -1 }, { x: 30, y: 60 }, { x: 0, y: 60 },
    ],
  },
  nestedArcInArc: {
    name: 'nestedArcInArc',
    closed: true,
    sideIn: { x: 50, y: 20 },
    sideOut: { x: 50, y: -30 },
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 70, y: 60, bulge: -0.2679491924 }, { x: 60, y: 42.6794919243, bulge: 0.5 },
      { x: 40, y: 42.6794919243, bulge: -0.2679491924 }, { x: 30, y: 60 }, { x: 0, y: 60 },
    ],
  },
  openConsecNonTan: {
    name: 'openConsecNonTan',
    closed: false,
    sideIn: { x: 20, y: 20 },
    sideOut: { x: 20, y: -20 },
    vertices: [
      { x: 0, y: 0, bulge: -1 }, { x: 20, y: 0, bulge: -1 }, { x: 40, y: 0 },
    ],
  },
  tangentSCurve: {
    name: 'tangentSCurve',
    closed: false,
    sideIn: { x: 10, y: 15 },
    sideOut: { x: 10, y: -15 },
    vertices: [
      { x: 0, y: 0 }, { x: 20, y: 0, bulge: 0.4142135624 },
      { x: 30, y: 10, bulge: -0.4142135624 }, { x: 40, y: 20 }, { x: 60, y: 20 },
    ],
  },
};

/** Exact reference facit verified via accoreconsole (length, area, part count, arc count & sorted radii). */
const REFERENCE_FACIT: readonly FacitRow[] = [
  // 1. notchR10
  { name: 'notchR10', side: 'IN', d: 3, parts: 1, area: 4887.8375, len: 305.4879, radii: [13] },
  { name: 'notchR10', side: 'OUT', d: 3, parts: 1, area: 6878.3547, len: 359.5428, radii: [7] },
  { name: 'notchR10', side: 'IN', d: 5, parts: 1, area: 4293.7448, len: 288.6445, radii: [15] },
  { name: 'notchR10', side: 'OUT', d: 5, parts: 1, area: 7600, len: 371.4159, radii: [5, 5, 5] },
  { name: 'notchR10', side: 'IN', d: 7, parts: 1, area: 3733.132, len: 271.994, radii: [17] },
  { name: 'notchR10', side: 'OUT', d: 7, parts: 1, area: 8358.8319, len: 387.4159, radii: [3, 7, 7] },
  { name: 'notchR10', side: 'IN', d: 10, parts: 1, area: 2954.3261, len: 247.2469, radii: [20] },
  { name: 'notchR10', side: 'OUT', d: 10, parts: 1, area: 9557.0796, len: 411.4159, radii: [10, 10] },
  { name: 'notchR10', side: 'IN', d: 15, parts: 1, area: 1820.4405, len: 206.3648, radii: [25] },
  // 2. domeR10
  { name: 'domeR10', side: 'IN', d: 3, parts: 1, area: 5193.6453, len: 311.5428, radii: [7] },
  { name: 'domeR10', side: 'OUT', d: 3, parts: 1, area: 7184.1625, len: 353.4879, radii: [13] },
  { name: 'domeR10', side: 'IN', d: 5, parts: 1, area: 4600, len: 291.4159, radii: [5, 5, 5] },
  { name: 'domeR10', side: 'OUT', d: 5, parts: 1, area: 7906.2552, len: 368.6445, radii: [15] },
  { name: 'domeR10', side: 'IN', d: 7, parts: 1, area: 4033.1681, len: 275.4159, radii: [3, 7, 7] },
  { name: 'domeR10', side: 'OUT', d: 7, parts: 1, area: 8658.868, len: 383.994, radii: [17] },
  { name: 'domeR10', side: 'IN', d: 10, parts: 1, area: 3242.9204, len: 251.4159, radii: [10, 10] },
  { name: 'domeR10', side: 'OUT', d: 10, parts: 1, area: 9845.6739, len: 407.2469, radii: [20] },
  { name: 'domeR10', side: 'OUT', d: 15, parts: 1, area: 11979.5595, len: 446.3648, radii: [25] },
  // 3. shallowNotch (R=12.5)
  { name: 'shallowNotch', side: 'IN', d: 3, parts: 1, area: 4997.1404, len: 298.8195, radii: [15.5] },
  { name: 'shallowNotch', side: 'OUT', d: 3, parts: 1, area: 6936.4209, len: 347.736, radii: [9.5] },
  { name: 'shallowNotch', side: 'IN', d: 6.25, parts: 1, area: 4068.7062, len: 272.5393, radii: [18.75] },
  { name: 'shallowNotch', side: 'OUT', d: 6.25, parts: 1, area: 8110.411, len: 374.8705, radii: [6.25] },
  { name: 'shallowNotch', side: 'IN', d: 10, parts: 1, area: 3103.4025, len: 242.3011, radii: [22.5] },
  { name: 'shallowNotch', side: 'OUT', d: 10, parts: 1, area: 9561.9339, len: 403.1824, radii: [2.5, 10, 10] },
  { name: 'shallowNotch', side: 'IN', d: 12.5, parts: 1, area: 2522.8118, len: 222.1751, radii: [25] },
  { name: 'shallowNotch', side: 'OUT', d: 12.5, parts: 1, area: 10594.8899, len: 423.1824, radii: [12.5, 12.5] },
  // 4. shallowDome (R=12.5)
  { name: 'shallowDome', side: 'IN', d: 3, parts: 1, area: 5135.5791, len: 299.736, radii: [9.5] },
  { name: 'shallowDome', side: 'OUT', d: 3, parts: 1, area: 7074.8596, len: 346.8195, radii: [15.5] },
  { name: 'shallowDome', side: 'IN', d: 6.25, parts: 1, area: 4202.089, len: 274.8705, radii: [6.25] },
  { name: 'shallowDome', side: 'OUT', d: 6.25, parts: 1, area: 8243.7938, len: 372.5393, radii: [18.75] },
  { name: 'shallowDome', side: 'IN', d: 12.5, parts: 1, area: 2655.1101, len: 223.1824, radii: [12.5, 12.5] },
  { name: 'shallowDome', side: 'OUT', d: 12.5, parts: 1, area: 10727.1882, len: 422.1751, radii: [25] },
  // 5. deepArcNotch (240°, R=10)
  { name: 'deepArcNotch', side: 'IN', d: 3, parts: 1, area: 4758.7413, len: 315.1662, radii: [13] },
  { name: 'deepArcNotch', side: 'OUT', d: 3, parts: 1, area: 6816.9614, len: 368.5674, radii: [3, 3, 7] },
  { name: 'deepArcNotch', side: 'IN', d: 5, parts: 1, area: 4146.5708, len: 297.1239, radii: [15] },
  { name: 'deepArcNotch', side: 'OUT', d: 5, parts: 1, area: 7570.0962, len: 384.5674, radii: [5, 5, 5] },
  { name: 'deepArcNotch', side: 'IN', d: 10, parts: 1, area: 2769.5782, len: 253.9948, radii: [20] },
  { name: 'deepArcNotch', side: 'OUT', d: 10, parts: 1, area: 9574.8159, len: 403.6234, radii: [10, 10] },
  { name: 'deepArcNotch', side: 'IN', d: 15, parts: 1, area: 1604.5791, len: 212.1382, radii: [25] },
  { name: 'deepArcNotch', side: 'OUT', d: 15, parts: 1, area: 11684.7413, len: 441.1439, radii: [15, 15] },
  // 6. openCollinearNotch (R=5)
  { name: 'openCollinearNotch', side: 'IN', d: 2, parts: 1, area: 0, len: 94.5182, radii: [7] },
  { name: 'openCollinearNotch', side: 'OUT', d: 2, parts: 1, area: 0, len: 99.331, radii: [3] },
  { name: 'openCollinearNotch', side: 'IN', d: 2.5, parts: 1, area: 0, len: 94.3223, radii: [7.5] },
  { name: 'openCollinearNotch', side: 'OUT', d: 2.5, parts: 1, area: 0, len: 95.708, radii: [2.5, 2.5, 2.5] },
  { name: 'openCollinearNotch', side: 'IN', d: 4, parts: 1, area: 0, len: 93.8598, radii: [9] },
  { name: 'openCollinearNotch', side: 'OUT', d: 4, parts: 1, area: 0, len: 95.708, radii: [1, 4, 4] },
  { name: 'openCollinearNotch', side: 'IN', d: 5, parts: 1, area: 0, len: 93.6234, radii: [10] },
  { name: 'openCollinearNotch', side: 'OUT', d: 5, parts: 1, area: 0, len: 95.708, radii: [5, 5] },
  { name: 'openCollinearNotch', side: 'IN', d: 8, parts: 1, area: 0, len: 93.1121, radii: [13] },
  { name: 'openCollinearNotch', side: 'OUT', d: 8, parts: 1, area: 0, len: 90.8021, radii: [8, 8] },
  // 7. openFirstArc (R=5)
  { name: 'openFirstArc', side: 'IN', d: 2, parts: 1, area: 0, len: 44.3779, radii: [3] },
  { name: 'openFirstArc', side: 'OUT', d: 2, parts: 1, area: 0, len: 48.2547, radii: [7] },
  { name: 'openFirstArc', side: 'IN', d: 2.5, parts: 1, area: 0, len: 41.781, radii: [2.5, 2.5] },
  { name: 'openFirstArc', side: 'OUT', d: 2.5, parts: 1, area: 0, len: 48.9421, radii: [7.5] },
  { name: 'openFirstArc', side: 'IN', d: 5, parts: 1, area: 0, len: 37.854, radii: [5] },
  { name: 'openFirstArc', side: 'OUT', d: 5, parts: 1, area: 0, len: 52.5197, radii: [10] },
  { name: 'openFirstArc', side: 'IN', d: 8, parts: 1, area: 0, len: 35.4011, radii: [8] },
  { name: 'openFirstArc', side: 'OUT', d: 8, parts: 1, area: 0, len: 56.9764, radii: [13] },
  // 8. openLastArc (R=5)
  { name: 'openLastArc', side: 'IN', d: 2, parts: 1, area: 0, len: 44.3779, radii: [3] },
  { name: 'openLastArc', side: 'OUT', d: 2, parts: 1, area: 0, len: 48.2547, radii: [7] },
  { name: 'openLastArc', side: 'IN', d: 2.5, parts: 1, area: 0, len: 41.781, radii: [2.5, 2.5] },
  { name: 'openLastArc', side: 'OUT', d: 2.5, parts: 1, area: 0, len: 48.9421, radii: [7.5] },
  { name: 'openLastArc', side: 'IN', d: 5, parts: 1, area: 0, len: 37.854, radii: [5] },
  { name: 'openLastArc', side: 'OUT', d: 5, parts: 1, area: 0, len: 52.5197, radii: [10] },
  { name: 'openLastArc', side: 'IN', d: 8, parts: 1, area: 0, len: 35.4011, radii: [8] },
  { name: 'openLastArc', side: 'OUT', d: 8, parts: 1, area: 0, len: 56.9764, radii: [13] },
  // 9. multiArcWave (R10, R6, R10)
  { name: 'multiArcWave', side: 'IN', d: 2, parts: 1, area: 0, len: 123.9492, radii: [8, 8, 8] },
  { name: 'multiArcWave', side: 'OUT', d: 2, parts: 1, area: 0, len: 120.2815, radii: [4, 12, 12] },
  { name: 'multiArcWave', side: 'IN', d: 6, parts: 1, area: 0, len: 121.6814, radii: [4, 4, 6, 6, 12] },
  { name: 'multiArcWave', side: 'OUT', d: 6, parts: 1, area: 0, len: 118.5655, radii: [16, 16] },
  { name: 'multiArcWave', side: 'IN', d: 10, parts: 1, area: 0, len: 121.6814, radii: [10, 10, 16] },
  { name: 'multiArcWave', side: 'OUT', d: 10, parts: 1, area: 0, len: 104.3387, radii: [20, 20] },
  { name: 'multiArcWave', side: 'IN', d: 14, parts: 1, area: 0, len: 100.1007, radii: [14, 14, 20] },
  { name: 'multiArcWave', side: 'OUT', d: 14, parts: 1, area: 0, len: 101.5423, radii: [24, 24] },
  // 10. nestedArcPlate
  { name: 'nestedArcPlate', side: 'IN', d: 2.5, parts: 1, area: 7988.9613, len: 407.595, radii: [2.5, 2.5, 12.5] },
  { name: 'nestedArcPlate', side: 'OUT', d: 2.5, parts: 1, area: 10125.7065, len: 448.0793, radii: [7.5, 7.5, 7.5] },
  { name: 'nestedArcPlate', side: 'IN', d: 5, parts: 1, area: 6993.7448, len: 388.6445, radii: [15] },
  { name: 'nestedArcPlate', side: 'OUT', d: 5, parts: 1, area: 11257.0796, len: 462.8319, radii: [5, 5, 5, 10, 10] },
  { name: 'nestedArcPlate', side: 'IN', d: 10, parts: 1, area: 5154.3261, len: 347.2469, radii: [20] },
  { name: 'nestedArcPlate', side: 'OUT', d: 10, parts: 1, area: 13663.3348, len: 500.0604, radii: [10, 10, 15, 15] },
  // 11. microArcPlate (R=0.2)
  { name: 'microArcPlate', side: 'IN', d: 0.05, parts: 1, area: 5983.9367, len: 319.7948, radii: [0.25] },
  { name: 'microArcPlate', side: 'OUT', d: 0.05, parts: 1, area: 6015.9599, len: 320.6903, radii: [0.15] },
  { name: 'microArcPlate', side: 'IN', d: 0.1, parts: 1, area: 5967.9575, len: 319.3729, radii: [0.3] },
  { name: 'microArcPlate', side: 'OUT', d: 0.1, parts: 1, area: 6032, len: 321.0283, radii: [0.1, 0.1, 0.1] },
  { name: 'microArcPlate', side: 'IN', d: 0.2, parts: 1, area: 5936.0617, len: 318.5449, radii: [0.4] },
  { name: 'microArcPlate', side: 'OUT', d: 0.2, parts: 1, area: 6064.1428, len: 321.8283, radii: [0.2, 0.2] },
  // 12. nearStraightArcPlate (bulge=-0.01)
  { name: 'nearStraightArcPlate', side: 'IN', d: 2, parts: 1, area: 5374.664, len: 304.0013, radii: [502.05] },
  { name: 'nearStraightArcPlate', side: 'OUT', d: 2, parts: 1, area: 6654.6693, len: 336.0013, radii: [498.05] },
  { name: 'nearStraightArcPlate', side: 'IN', d: 5, parts: 1, area: 4498.66, len: 280.0013, radii: [505.0501] },
  { name: 'nearStraightArcPlate', side: 'OUT', d: 5, parts: 1, area: 7698.6733, len: 360.0013, radii: [495.0499] },
  { name: 'nearStraightArcPlate', side: 'IN', d: 10, parts: 1, area: 3198.6534, len: 240.0013, radii: [510.0498] },
  { name: 'nearStraightArcPlate', side: 'OUT', d: 10, parts: 1, area: 9598.68, len: 400.0013, radii: [490.0498] },
  // 13. angledArcCorner
  { name: 'angledArcCorner', side: 'IN', d: 3, parts: 1, area: 5011.5698, len: 291.0676, radii: [13] },
  { name: 'angledArcCorner', side: 'OUT', d: 3, parts: 1, area: 6907.8392, len: 342.5472, radii: [7] },
  { name: 'angledArcCorner', side: 'IN', d: 5, parts: 1, area: 4445.4594, len: 275.0826, radii: [15] },
  { name: 'angledArcCorner', side: 'OUT', d: 5, parts: 1, area: 7594.635, len: 353.5619, radii: [5, 5, 5] },
  { name: 'angledArcCorner', side: 'IN', d: 10, parts: 1, area: 3168.4853, len: 235.831, radii: [20] },
  { name: 'angledArcCorner', side: 'OUT', d: 10, parts: 1, area: 9457.0796, len: 391.4159, radii: [10, 10] },
  // 14. doubleOppositeNotch (including exact tangent pinch split at IN d=10!)
  { name: 'doubleOppositeNotch', side: 'IN', d: 3, parts: 1, area: 2819.6749, len: 274.9758, radii: [13, 13] },
  { name: 'doubleOppositeNotch', side: 'OUT', d: 3, parts: 1, area: 4640.7093, len: 335.0856, radii: [7, 7] },
  { name: 'doubleOppositeNotch', side: 'IN', d: 5, parts: 1, area: 2287.4896, len: 257.289, radii: [15, 15] },
  { name: 'doubleOppositeNotch', side: 'OUT', d: 5, parts: 1, area: 5300, len: 342.8319, radii: [5, 5, 5, 5, 5, 5] },
  { name: 'doubleOppositeNotch', side: 'IN', d: 10, parts: 2, area: 1108.6521, len: 214.4938, radii: [20, 20, 20, 20] },
  { name: 'doubleOppositeNotch', side: 'OUT', d: 10, parts: 1, area: 7114.1593, len: 382.8319, radii: [10, 10, 10, 10] },
  { name: 'doubleOppositeNotch', side: 'IN', d: 15, parts: 2, area: 345.2574, len: 108.3794, radii: [25, 25, 25, 25] },
  // 15. scallopPlate (180° arc-arc cusp)
  { name: 'scallopPlate', side: 'IN', d: 3, parts: 1, area: 4716.4507, len: 308.3065, radii: [13, 13] },
  { name: 'scallopPlate', side: 'OUT', d: 3, parts: 1, area: 6755.5228, len: 370.9587, radii: [3, 7, 7] },
  { name: 'scallopPlate', side: 'IN', d: 5, parts: 1, area: 4117.7527, len: 290.5363, radii: [15, 15] },
  { name: 'scallopPlate', side: 'OUT', d: 5, parts: 1, area: 7500, len: 382.8319, radii: [5, 5, 5, 5, 5] },
  { name: 'scallopPlate', side: 'IN', d: 10, parts: 1, area: 2771.6815, len: 248.1908, radii: [20, 20] },
  { name: 'scallopPlate', side: 'OUT', d: 10, parts: 1, area: 9514.1593, len: 422.8319, radii: [10, 10, 10] },
  // 16. nestedArcInArc
  { name: 'nestedArcInArc', side: 'IN', d: 3, parts: 1, area: 4478.9085, len: 321.0871, radii: [9.5, 23, 23] },
  { name: 'nestedArcInArc', side: 'OUT', d: 3, parts: 1, area: 6550.65, len: 370.4035, radii: [15.5, 17, 17] },
  { name: 'nestedArcInArc', side: 'IN', d: 5, parts: 1, area: 3851.9614, len: 306.0257, radii: [7.5, 25, 25] },
  { name: 'nestedArcInArc', side: 'OUT', d: 5, parts: 1, area: 7309.1871, len: 388.314, radii: [15, 15, 17.5] },
  { name: 'nestedArcInArc', side: 'IN', d: 10, parts: 1, area: 2458.7193, len: 259.5275, radii: [2.5, 10, 10, 30, 30] },
  { name: 'nestedArcInArc', side: 'OUT', d: 10, parts: 1, area: 9298.3727, len: 418.7989, radii: [10, 10, 10, 10, 22.5] },
  // 17. openConsecNonTan (2 consecutive non-tangent arcs, no lines)
  { name: 'openConsecNonTan', side: 'IN', d: 3, parts: 1, area: 0, len: 63.6593, radii: [13, 13] },
  { name: 'openConsecNonTan', side: 'OUT', d: 3, parts: 1, area: 0, len: 53.4071, radii: [3, 7, 7] },
  { name: 'openConsecNonTan', side: 'OUT', d: 5, parts: 1, area: 0, len: 47.1239, radii: [5, 5, 5] },
  { name: 'openConsecNonTan', side: 'IN', d: 10, parts: 1, area: 0, len: 83.7758, radii: [20, 20] },
  { name: 'openConsecNonTan', side: 'OUT', d: 10, parts: 1, area: 0, len: 31.4159, radii: [10] },
  { name: 'openConsecNonTan', side: 'IN', d: 15, parts: 1, area: 0, len: 99.1157, radii: [25, 25] },
  { name: 'openConsecNonTan', side: 'OUT', d: 15, parts: 1, area: 0, len: 21.8918, radii: [15] },
  // 18. tangentSCurve
  { name: 'tangentSCurve', side: 'IN', d: 3, parts: 1, area: 0, len: 71.4159, radii: [7, 13] },
  { name: 'tangentSCurve', side: 'OUT', d: 3, parts: 1, area: 0, len: 71.4159, radii: [7, 13] },
  { name: 'tangentSCurve', side: 'IN', d: 5, parts: 1, area: 0, len: 71.4159, radii: [5, 15] },
  { name: 'tangentSCurve', side: 'OUT', d: 5, parts: 1, area: 0, len: 71.4159, radii: [5, 15] },
  { name: 'tangentSCurve', side: 'IN', d: 10, parts: 1, area: 0, len: 71.4159, radii: [20] },
  { name: 'tangentSCurve', side: 'OUT', d: 10, parts: 1, area: 0, len: 71.4159, radii: [20] },
  { name: 'tangentSCurve', side: 'IN', d: 15, parts: 1, area: 0, len: 69.7411, radii: [25] },
  { name: 'tangentSCurve', side: 'OUT', d: 15, parts: 1, area: 0, len: 69.7411, radii: [25] },
];

describe('offsetPolylineDetailed — arc contours between straight segments, d = R/2, d >= R, open chains & fuzz', () => {
  it('matches exact reference facit (length, area, arc count, radii, zero self-intersections) across 18 shapes IN & OUT', () => {
    for (const row of REFERENCE_FACIT) {
      const shape = SHAPES[row.name];
      const sp = row.side === 'IN' ? shape.sideIn : shape.sideOut;
      const res = offsetPolylineDetailed(shape.vertices, shape.closed, row.d, sp);

      expect(res.status, `${row.name} ${row.side} d=${row.d} status`).toBe('ok');
      expect(res.polylines, `${row.name} ${row.side} d=${row.d} parts`).toHaveLength(row.parts);

      let totalArea = 0;
      let totalLen = 0;
      const allRadii: number[] = [];
      for (const part of res.polylines) {
        expect(part.closed, `${row.name} ${row.side} d=${row.d} closed`).toBe(shape.closed);
        assertNoSelfIntersection(part.vertices, part.closed);
        const m = polyMetrics(part.vertices, part.closed);
        totalArea += m.area;
        totalLen += m.len;
        allRadii.push(...m.radii);
      }
      allRadii.sort((x, y) => x - y);

      expect(totalLen, `${row.name} ${row.side} d=${row.d} len`).toBeCloseTo(row.len, 2);
      if (shape.closed) {
        expect(totalArea, `${row.name} ${row.side} d=${row.d} area`).toBeCloseTo(row.area, 1);
      }
      expect(allRadii.length, `${row.name} ${row.side} d=${row.d} arcCount`).toBe(row.radii.length);
      for (let k = 0; k < row.radii.length; k++) {
        expect(allRadii[k], `${row.name} ${row.side} d=${row.d} radius[${k}]`).toBeCloseTo(row.radii[k], 2);
      }
    }
  });

  it('never returns no-room when offsetting closed arc plates outward (including d > R) and keeps exact distance', () => {
    const cases: Array<{ name: keyof typeof SHAPES; side: 'IN' | 'OUT'; d: number }> = [
      { name: 'notchR10', side: 'OUT', d: 15 },
      { name: 'notchR10', side: 'OUT', d: 40 },
      { name: 'domeR10', side: 'IN', d: 15 },
      { name: 'shallowNotch', side: 'OUT', d: 13 },
      { name: 'shallowNotch', side: 'OUT', d: 25 },
      { name: 'shallowDome', side: 'IN', d: 15 },
      { name: 'microArcPlate', side: 'OUT', d: 1 },
      { name: 'microArcPlate', side: 'OUT', d: 5 },
      { name: 'doubleOppositeNotch', side: 'OUT', d: 15 },
      { name: 'scallopPlate', side: 'OUT', d: 15 },
      { name: 'angledArcCorner', side: 'OUT', d: 15 },
      { name: 'nestedArcPlate', side: 'OUT', d: 15 },
    ];
    for (const c of cases) {
      const shape = SHAPES[c.name];
      const sp = c.side === 'IN' ? shape.sideIn : shape.sideOut;
      const res = offsetPolylineDetailed(shape.vertices, shape.closed, c.d, sp);
      expect(res.status, `${c.name} ${c.side} d=${c.d}`).toBe('ok');
      expect(res.polylines.length).toBeGreaterThanOrEqual(1);
      const origArea = Math.abs(polylineSignedArea(shape.vertices, true));
      let totalArea = 0;
      for (const part of res.polylines) {
        expect(part.closed).toBe(true);
        assertNoSelfIntersection(part.vertices, true);
        totalArea += Math.abs(polylineSignedArea(part.vertices, true));
        // Every sampled point on the contour must stay >= d - tol from the original shape (never gouges)
        for (const p of sampleDensePoints(part.vertices, true, 12)) {
          const dOrig = exactDistPointToPolyline(p, shape.vertices, true);
          expect(dOrig, `${c.name} ${c.side} d=${c.d} minDist`).toBeGreaterThanOrEqual(c.d - 1e-3);
        }
      }
      if (c.side === 'OUT') {
        expect(totalArea).toBeGreaterThan(origArea);
      } else {
        expect(totalArea).toBeLessThan(origArea);
      }
    }
  });

  it('merges collinear neighbor segments into a single segment when no diverging corner remains', () => {
    // Straight U-notch closing outward -> top edge becomes ONE straight segment (4 vertices total, not 5)
    const uNotch: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
      { x: 60, y: 60 }, { x: 60, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 60 }, { x: 0, y: 60 },
    ];
    const res = offsetPolylineDetailed(uNotch, true, 15, { x: 50, y: -30 });
    expect(res.status).toBe('ok');
    expect(res.polylines).toHaveLength(1);
    expect(res.polylines[0].vertices).toHaveLength(4);

    // Open straight line with collinear tangent-collapsed tiny bump (smooth S-return to same line)
    const openU: PolylineVertex[] = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: -5 }, { x: 50, y: -5 }, { x: 50, y: 0 }, { x: 90, y: 0 },
    ];
    const resOpen = offsetPolylineDetailed(openU, false, 10, { x: 45, y: 20 });
    expect(resOpen.status).toBe('ok');
    expect(resOpen.polylines).toHaveLength(1);
    expect(resOpen.polylines[0].closed).toBe(false);
    expect(resOpen.polylines[0].vertices).toHaveLength(2);
  });

  it('passes seeded random fuzz test: exact distance invariant & zero self-intersections across 60 random arc shapes', () => {
    // Deterministic mulberry32 PRNG (fixed seed)
    let state = 0x5eed2026;
    const rand = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const range = (lo: number, hi: number) => lo + (hi - lo) * rand();

    let checkedResults = 0;

    for (let trial = 0; trial < 30; trial++) {
      // Closed plate with 1 or 2 random arcs on top edge (varying chord, bulge sign & magnitude)
      const w = range(80, 140);
      const h = range(50, 90);
      const chord = range(8, 24);
      const cx = w * 0.5 + range(-10, 10);
      const bulgeChoices = [-1.4, -1.0, -0.6, -0.25, -0.02, 0.02, 0.35, 0.7, 1.0, 1.3];
      const bulge = bulgeChoices[Math.floor(rand() * bulgeChoices.length)];
      const rArc = (chord / 2) / Math.sin(2 * Math.atan(Math.abs(bulge)));

      const closedPlate: PolylineVertex[] = [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: cx + chord * 0.5, y: h, bulge },
        { x: cx - chord * 0.5, y: h },
        { x: 0, y: h },
      ];
      // Test d < R/2, d = R/2, d = R, and d > R (capped to keep inward interesting)
      const dists = [
        Math.max(0.5, Math.min(rArc * 0.3, h * 0.2)),
        Math.max(0.5, Math.min(rArc * 0.5, h * 0.25)),
        Math.max(1.0, Math.min(rArc, h * 0.35)),
        Math.max(1.5, Math.min(rArc * 1.4, h * 0.4)),
      ];
      const origArea = Math.abs(polylineSignedArea(closedPlate, true));
      for (const d of dists) {
        // Outward MUST ALWAYS succeed
        const outRes = offsetPolylineDetailed(closedPlate, true, d, { x: w * 0.5, y: -50 });
        expect(outRes.status, `trial=${trial} OUT d=${d} bulge=${bulge}`).toBe('ok');
        expect(outRes.polylines.length).toBeGreaterThanOrEqual(1);
        let outArea = 0;
        for (const part of outRes.polylines) {
          assertNoSelfIntersection(part.vertices, part.closed);
          outArea += Math.abs(polylineSignedArea(part.vertices, true));
          const pts = sampleDensePoints(part.vertices, part.closed, 10);
          for (const p of pts) {
            const dp = exactDistPointToPolyline(p, closedPlate, true);
            expect(dp, `trial=${trial} OUT d=${d} minDist`).toBeGreaterThanOrEqual(d - Math.max(1e-3, d * 1e-4));
          }
          // Every piece's midpoint must lie at exact distance d (except mitered corner extensions where >= d)
          const pcs = decomposePolyline(part.vertices, part.closed);
          let exactCount = 0;
          for (const pc of pcs) {
            const mid =
              pc.kind === 'line'
                ? { x: (pc.p1.x + pc.p2.x) * 0.5, y: (pc.p1.y + pc.p2.y) * 0.5 }
                : (() => {
                    let sw = pc.arc.clockwise ? pc.arc.startAngle - pc.arc.endAngle : pc.arc.endAngle - pc.arc.startAngle;
                    while (sw <= 0) sw += Math.PI * 2;
                    const ang = pc.arc.startAngle + (pc.arc.clockwise ? -0.5 : 0.5) * sw;
                    return { x: pc.arc.center.x + pc.arc.radius * Math.cos(ang), y: pc.arc.center.y + pc.arc.radius * Math.sin(ang) };
                  })();
            const dm = exactDistPointToPolyline(mid, closedPlate, true);
            if (Math.abs(dm - d) <= Math.max(1e-2, d * 1e-3)) exactCount++;
          }
          expect(exactCount).toBeGreaterThanOrEqual(3);
          checkedResults++;
        }
        expect(outArea).toBeGreaterThan(origArea);

        // Inward: if ok, must also satisfy distance >= d and no self-intersections
        const inRes = offsetPolylineDetailed(closedPlate, true, d, { x: w * 0.5, y: h * 0.25 });
        if (inRes.status === 'ok') {
          for (const part of inRes.polylines) {
            assertNoSelfIntersection(part.vertices, part.closed);
            for (const p of sampleDensePoints(part.vertices, part.closed, 10)) {
              const dp = exactDistPointToPolyline(p, closedPlate, true);
              expect(dp, `trial=${trial} IN d=${d} minDist`).toBeGreaterThanOrEqual(d - Math.max(1e-3, d * 1e-4));
            }
            checkedResults++;
          }
        }
      }
    }

    for (let trial = 0; trial < 30; trial++) {
      // Open polylines with straight + arc + straight or terminal arcs or consecutive arcs
      const chord = range(8, 20);
      const b1 = [-1, -0.5, 0.5, 1][Math.floor(rand() * 4)];
      const r1 = (chord / 2) / Math.sin(2 * Math.atan(Math.abs(b1)));
      const mode = trial % 3;
      const openVerts: PolylineVertex[] =
        mode === 0
          ? [{ x: 0, y: 0 }, { x: 30, y: 0, bulge: b1 }, { x: 30 + chord, y: 0 }, { x: 60 + chord, y: 0 }]
          : mode === 1
            ? [{ x: 0, y: 0, bulge: b1 }, { x: chord, y: 0 }, { x: chord + 40, y: 0 }]
            : [{ x: 0, y: 0 }, { x: 25, y: 0, bulge: b1 }, { x: 25 + chord, y: 0, bulge: -b1 }, { x: 25 + 2 * chord, y: 0 }, { x: 55 + 2 * chord, y: 0 }];

      for (const d of [r1 * 0.3, r1 * 0.5, r1, r1 * 1.4]) {
        for (const sidePt of [{ x: 15, y: 40 }, { x: 15, y: -40 }]) {
          const res = offsetPolylineDetailed(openVerts, false, d, sidePt);
          expect(res.status, `open trial=${trial} mode=${mode} d=${d}`).toBe('ok');
          // Must stay 1 continuous open chain (never falsely split!)
          expect(res.polylines, `open trial=${trial} mode=${mode} d=${d} parts`).toHaveLength(1);
          expect(res.polylines[0].closed).toBe(false);
          assertNoSelfIntersection(res.polylines[0].vertices, false);
          for (const p of sampleDensePoints(res.polylines[0].vertices, false, 10)) {
            const dp = exactDistPointToPolyline(p, openVerts, false);
            expect(dp, `open trial=${trial} d=${d} minDist`).toBeGreaterThanOrEqual(d - Math.max(1e-3, d * 1e-4));
          }
          checkedResults++;
        }
      }
    }

    expect(checkedResults).toBeGreaterThan(300);
  });

  it('keeps near-linear performance scaling on 2000-vertex shapes (measured relative to 500-vertex shape in same run)', () => {
    const buildDumbbell = (lobeSegs: number): PolylineVertex[] => {
      const verts: PolylineVertex[] = [];
      const aNeck = Math.asin(10 / 50);
      for (let i = 0; i <= lobeSegs; i++) {
        const a = aNeck + ((2 * Math.PI - 2 * aNeck) * i) / lobeSegs;
        verts.push({ x: -60 + 50 * Math.cos(a), y: 50 * Math.sin(a) });
      }
      for (let i = 0; i <= lobeSegs; i++) {
        const a = Math.PI + aNeck + ((2 * Math.PI - 2 * aNeck) * i) / lobeSegs;
        verts.push({ x: 60 + 50 * Math.cos(a), y: 50 * Math.sin(a) });
      }
      return verts;
    };

    const medium = buildDumbbell(250); // ~502 verts
    const large = buildDumbbell(1000); // ~2002 verts

    // Warmup JIT
    offsetPolylineDetailed(medium, true, 15, { x: -60, y: 0 });
    offsetPolylineDetailed(large, true, 15, { x: -60, y: 0 });

    const medianMs = (verts: PolylineVertex[]): number => {
      const samples: number[] = [];
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        const r = offsetPolylineDetailed(verts, true, 15, { x: -60, y: 0 });
        samples.push(performance.now() - t0);
        expect(r.status).toBe('ok');
        expect(r.polylines).toHaveLength(2);
      }
      samples.sort((a, b) => a - b);
      return samples[1];
    };

    const tMed = Math.max(0.5, medianMs(medium));
    const tLarge = medianMs(large);

    // 4x vertex increase (500 -> 2000) should stay well below quadratic (16x); allow generous 14x headroom
    expect(tLarge / tMed).toBeLessThan(14);
  });
});
