import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CadDocument, CadEntity, EllipseEntity, PolylineEntity } from '@core/index';
import { createBlankDocument } from '@core/index';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';
import * as svgImport from './svgImporter';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { cpuNow } from '../../test-support/cpuTime';

/**
 * Facit for svg-import-kurver-01 (K6): curves are kept within 0.01 mm of the mathematical curve at the chosen size,
 * circles stay circles, closed paths stay closed without a doubled point, the size is known in mm before insertion,
 * and what is not brought in is counted. Every SVG here is synthetic.
 */

type P = { x: number; y: number };
/** A reference curve in CAD coordinates: t in [0, 1] → point. */
type Curve = (t: number) => P;

const TOL_MM = 0.01;
/** "Exact": the floor of this measurement (chords of the dense reference), 500 times below the tolerance. */
const EXACT = 2e-5;
const { importSvgToCadDocument } = svgImport;
// Looked up at call time so the facit runs (red) against the importer before this API existed.
const inspectSvgSize = (text: string) =>
  (svgImport as unknown as { inspectSvgSize: (t: string) => { widthMm: number; heightMm: number; physical: boolean; dpi: number } }).inspectSvgSize(text);

// ---------- independent reference geometry (written for the test, not taken from the importer) ----------

const cubic = (p0: P, p1: P, p2: P, p3: P): Curve => (t) => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
};
const quad = (p0: P, p1: P, p2: P): Curve => (t) => {
  const u = 1 - t;
  return { x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y };
};
const segment = (a: P, b: P): Curve => (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
/** Ellipse arc C + U cos θ + V sin θ for θ from a0 by sweep. */
const ellArc = (c: P, u: P, v: P, a0: number, sweep: number): Curve => (t) => {
  const a = a0 + sweep * t;
  return { x: c.x + u.x * Math.cos(a) + v.x * Math.sin(a), y: c.y + u.y * Math.cos(a) + v.y * Math.sin(a) };
};

/** SVG endpoint arc → curve (SVG 2 implementation notes B.2.4), in SVG user space. */
function svgArc(x1: number, y1: number, rx: number, ry: number, phiDeg: number, fa: number, fs: number, x2: number, y2: number): Curve {
  const phi = (phiDeg * Math.PI) / 180;
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const L = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (L > 1) { rx *= Math.sqrt(L); ry *= Math.sqrt(L); }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const k = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (k * rx * y1p) / ry, cyp = (-k * ry * x1p) / rx;
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI;
  if (fs && dt < 0) dt += 2 * Math.PI;
  return (t) => {
    const a = t1 + dt * t;
    const xr = rx * Math.cos(a), yr = ry * Math.sin(a);
    return { x: cp * xr - sp * yr + cx, y: sp * xr + cp * yr + cy };
  };
}

/** Map an SVG user-space curve to CAD (mm, Y up) for an SVG whose viewBox equals its size in mm. */
const flipY = (h: number, c: Curve, s = 1): Curve => (t) => {
  const p = c(t);
  return { x: p.x * s, y: (h - p.y) * s };
};

// ---------- distance from a point to imported geometry ----------

function distSeg(p: P, a: P, b: P): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** Arc of a bulged polyline segment as centre, radius, start angle and signed sweep. */
function bulgeArc(a: P, b: P, bulge: number) {
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  const r = chord / (2 * Math.abs(Math.sin(theta / 2)));
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord; // left normal
  const off = chord / 2 / Math.tan(theta / 2);
  const c = { x: mx + nx * off, y: my + ny * off };
  return { c, r, a0: Math.atan2(a.y - c.y, a.x - c.x), sweep: theta };
}

function distArc(p: P, c: P, r: number, a0: number, sweep: number, a: P, b: P): number {
  const ang = Math.atan2(p.y - c.y, p.x - c.x);
  let rel = (ang - a0) * Math.sign(sweep);
  rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (rel <= Math.abs(sweep)) return Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r);
  return Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y));
}

function polySegments(e: PolylineEntity): Array<{ a: P; b: P; bulge: number }> {
  const v = e.vertices;
  const n = e.closed ? v.length : v.length - 1;
  return Array.from({ length: n }, (_, i) => ({ a: v[i], b: v[(i + 1) % v.length], bulge: v[i].bulge ?? 0 }));
}

function ellipsePoint(e: EllipseEntity, a: number): P {
  const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
  const x = e.rx * Math.cos(a), y = e.ry * Math.sin(a);
  return { x: e.center.x + x * c - y * s, y: e.center.y + x * s + y * c };
}

function distToEntity(p: P, e: CadEntity): number {
  switch (e.type) {
    case 'line': return distSeg(p, e.p1, e.p2);
    case 'circle': return Math.abs(Math.hypot(p.x - e.center.x, p.y - e.center.y) - e.radius);
    case 'arc': {
      const sweepRaw = e.endAngle - e.startAngle;
      const ccw = ((sweepRaw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      const a = { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) };
      const b = { x: e.center.x + e.radius * Math.cos(e.endAngle), y: e.center.y + e.radius * Math.sin(e.endAngle) };
      return distArc(p, e.center, e.radius, e.startAngle, ccw, a, b);
    }
    case 'ellipse': {
      const a0 = e.startAngle ?? 0;
      let sw = (e.endAngle ?? 2 * Math.PI) - a0;
      if (sw <= 0) sw += 2 * Math.PI;
      // Nearest of dense chords (the chord sag at 4000 pieces is far below the tolerances measured here).
      let best = Infinity;
      let prev = ellipsePoint(e, a0);
      for (let i = 1; i <= 4000; i++) {
        const q = ellipsePoint(e, a0 + (sw * i) / 4000);
        best = Math.min(best, distSeg(p, prev, q));
        prev = q;
      }
      return best;
    }
    case 'polyline': {
      let best = Infinity;
      for (const s of polySegments(e)) {
        if (Math.abs(s.bulge) < 1e-12) best = Math.min(best, distSeg(p, s.a, s.b));
        else {
          const arc = bulgeArc(s.a, s.b, s.bulge);
          best = Math.min(best, distArc(p, arc.c, arc.r, arc.a0, arc.sweep, s.a, s.b));
        }
      }
      return best;
    }
    default: return Infinity;
  }
}

/** Dense points along imported geometry. */
function sampleEntity(e: CadEntity, per = 40): P[] {
  switch (e.type) {
    case 'line': return Array.from({ length: per + 1 }, (_, i) => segment(e.p1, e.p2)(i / per));
    case 'circle': return Array.from({ length: 720 }, (_, i) => ({ x: e.center.x + e.radius * Math.cos(i * Math.PI / 360), y: e.center.y + e.radius * Math.sin(i * Math.PI / 360) }));
    case 'ellipse': {
      const a0 = e.startAngle ?? 0;
      let sw = (e.endAngle ?? 2 * Math.PI) - a0;
      if (sw <= 0) sw += 2 * Math.PI;
      return Array.from({ length: 721 }, (_, i) => ellipsePoint(e, a0 + (sw * i) / 720));
    }
    case 'arc': {
      let sw = e.endAngle - e.startAngle;
      if (sw <= 0) sw += 2 * Math.PI;
      return Array.from({ length: 361 }, (_, i) => ({ x: e.center.x + e.radius * Math.cos(e.startAngle + sw * i / 360), y: e.center.y + e.radius * Math.sin(e.startAngle + sw * i / 360) }));
    }
    case 'polyline': {
      const out: P[] = [];
      for (const s of polySegments(e)) {
        if (Math.abs(s.bulge) < 1e-12) for (let i = 0; i <= per; i++) out.push(segment(s.a, s.b)(i / per));
        else {
          const arc = bulgeArc(s.a, s.b, s.bulge);
          for (let i = 0; i <= per; i++) {
            const a = arc.a0 + (arc.sweep * i) / per;
            out.push({ x: arc.c.x + arc.r * Math.cos(a), y: arc.c.y + arc.r * Math.sin(a) });
          }
        }
      }
      return out;
    }
    default: return [];
  }
}

/** Two-sided deviation between the reference curves and the imported geometry (Hausdorff on dense samples). */
function deviation(curves: Curve[], entities: CadEntity[]): number {
  let worst = 0;
  const ref: P[] = [];
  for (const c of curves) for (let i = 0; i <= 2000; i++) ref.push(c(i / 2000));
  for (const p of ref) worst = Math.max(worst, Math.min(...entities.map((e) => distToEntity(p, e))));
  // From the imported geometry back to the curve: nearest of the dense reference polyline.
  for (const e of entities) {
    for (const p of sampleEntity(e)) {
      let best = Infinity;
      for (let i = 1; i < ref.length; i++) best = Math.min(best, distSeg(p, ref[i - 1], ref[i]));
      worst = Math.max(worst, best);
    }
  }
  return worst;
}

const svg = (body: string, attrs = 'width="60mm" height="60mm" viewBox="0 0 60 60"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;
const geom = (doc: CadDocument) => doc.entities.filter((e) => e.type !== 'text');
const imp = (text: string, opts: Parameters<typeof importSvgToCadDocument>[2] = {}) =>
  importSvgToCadDocument(text, 'facit', { targetUnits: 'mm', ...opts });

function expectCleanClosed(e: CadEntity) {
  expect(e.type).toBe('polyline');
  const pl = e as PolylineEntity;
  expect(pl.closed).toBe(true);
  const v = pl.vertices;
  for (let i = 0; i < v.length; i++) {
    const n = v[(i + 1) % v.length];
    expect(Math.hypot(n.x - v[i].x, n.y - v[i].y)).toBeGreaterThan(1e-6);
  }
}

afterEach(() => vi.restoreAllMocks());

describe('1 · curves within 0.01 mm', () => {
  it('K6: a closed cubic logo outline is one closed contour with arcs, not 12 straight pieces', () => {
    // A logo-like drop: C then S back to the start, closed with Z.
    const res = imp(svg('<path d="M 10 30 C 10 5 50 5 50 30 S 10 55 10 30 Z" fill="none" stroke="#000"/>'));
    const g = geom(res.doc);
    expect(g).toHaveLength(1);
    expectCleanClosed(g[0]);
    expect((g[0] as PolylineEntity).vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-9)).toBe(true);
    const ref = [
      flipY(60, cubic({ x: 10, y: 30 }, { x: 10, y: 5 }, { x: 50, y: 5 }, { x: 50, y: 30 })),
      flipY(60, cubic({ x: 50, y: 30 }, { x: 50, y: 55 }, { x: 10, y: 55 }, { x: 10, y: 30 })),
    ];
    expect(deviation(ref, g)).toBeLessThanOrEqual(TOL_MM);
  });

  it('relative c, s, q, t and implicit repeats stay within tolerance', () => {
    const d = 'M 5 20 c 0 -10 10 -10 10 0 s 10 10 10 0 q 5 -10 10 0 t 10 0 t 10 0';
    const g = geom(imp(svg(`<path d="${d}" fill="none" stroke="#000"/>`)).doc);
    expect(g).toHaveLength(1);
    expect((g[0] as PolylineEntity).closed).toBe(false);
    const ref = [
      cubic({ x: 5, y: 20 }, { x: 5, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 20 }),
      cubic({ x: 15, y: 20 }, { x: 15, y: 30 }, { x: 25, y: 30 }, { x: 25, y: 20 }),
      quad({ x: 25, y: 20 }, { x: 30, y: 10 }, { x: 35, y: 20 }),
      quad({ x: 35, y: 20 }, { x: 40, y: 30 }, { x: 45, y: 20 }),
      quad({ x: 45, y: 20 }, { x: 50, y: 10 }, { x: 55, y: 20 }),
    ].map((c) => flipY(60, c));
    expect(deviation(ref, g)).toBeLessThanOrEqual(TOL_MM);
  });

  it('circular A arcs are exact bulges; all four flag combinations keep their direction', () => {
    for (const [fa, fs] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
      const g = geom(imp(svg(`<path d="M 20 30 L 25 30 A 10 10 0 ${fa} ${fs} 35 30 L 40 30" fill="none" stroke="#000"/>`)).doc);
      expect(g).toHaveLength(1);
      const ref = [segment({ x: 20, y: 30 }, { x: 25, y: 30 }), svgArc(25, 30, 10, 10, 0, fa, fs, 35, 30), segment({ x: 35, y: 30 }, { x: 40, y: 30 })]
        .map((c) => flipY(60, c));
      expect(deviation(ref, g)).toBeLessThanOrEqual(EXACT);
    }
  });

  it('elliptical and rotated A arcs stay within tolerance', () => {
    const g = geom(imp(svg('<path d="M 10 30 A 20 8 30 1 1 50 30" fill="none" stroke="#000"/>')).doc);
    const ref = [flipY(60, svgArc(10, 30, 20, 8, 30, 1, 1, 50, 30))];
    expect(deviation(ref, g)).toBeLessThanOrEqual(TOL_MM);
  });

  it('a path that draws a full circle with two arcs comes in as one circle', () => {
    const g = geom(imp(svg('<path d="M 20 30 A 10 10 0 1 0 40 30 A 10 10 0 1 0 20 30 Z" fill="none" stroke="#000"/>')).doc);
    expect(g).toHaveLength(1);
    expect(g[0].type).toBe('circle');
    if (g[0].type === 'circle') {
      expect(g[0].radius).toBeCloseTo(10, 9);
      expect(g[0].center.x).toBeCloseTo(30, 9);
      expect(g[0].center.y).toBeCloseTo(30, 9);
    }
  });

  it('a single open arc in a path comes in as an arc', () => {
    const g = geom(imp(svg('<path d="M 20 30 A 10 10 0 0 1 40 30" fill="none" stroke="#000"/>')).doc);
    expect(g).toHaveLength(1);
    expect(g[0].type).toBe('arc');
    expect(deviation([flipY(60, svgArc(20, 30, 10, 10, 0, 0, 1, 40, 30))], g)).toBeLessThanOrEqual(EXACT);
  });

  it('a rounded rectangle keeps its exact corner arcs and is one closed contour', () => {
    const g = geom(imp(svg('<rect x="10" y="10" width="40" height="30" rx="5" fill="none" stroke="#000"/>')).doc);
    expect(g).toHaveLength(1);
    expectCleanClosed(g[0]);
    const pl = g[0] as PolylineEntity;
    expect(pl.vertices).toHaveLength(8);
    expect(pl.vertices.filter((v) => Math.abs(Math.abs(v.bulge ?? 0) - Math.tan(Math.PI / 8)) < 1e-9)).toHaveLength(4);
    const k = (x: number, y: number) => ({ x, y: 60 - y });
    const ref = [
      segment(k(15, 10), k(45, 10)), ellArc(k(45, 15), { x: 0, y: 5 }, { x: 5, y: 0 }, 0, Math.PI / 2),
      segment(k(50, 15), k(50, 35)), ellArc(k(45, 35), { x: 5, y: 0 }, { x: 0, y: -5 }, 0, Math.PI / 2),
      segment(k(45, 40), k(15, 40)), ellArc(k(15, 35), { x: 0, y: -5 }, { x: -5, y: 0 }, 0, Math.PI / 2),
      segment(k(10, 35), k(10, 15)), ellArc(k(15, 15), { x: -5, y: 0 }, { x: 0, y: 5 }, 0, Math.PI / 2),
    ];
    expect(deviation(ref, g)).toBeLessThanOrEqual(EXACT);
  });

  it('a rounded rectangle with rx ≠ ry stays within tolerance; ry alone also rounds', () => {
    const g = geom(imp(svg('<rect x="10" y="10" width="40" height="30" rx="8" ry="4" fill="none" stroke="#000"/>')).doc);
    expect(g).toHaveLength(1);
    expectCleanClosed(g[0]);
    const k = (x: number, y: number) => ({ x, y: 60 - y });
    const ref = [
      segment(k(18, 10), k(42, 10)), ellArc(k(42, 14), { x: 0, y: 4 }, { x: 8, y: 0 }, 0, Math.PI / 2),
      segment(k(50, 14), k(50, 36)), ellArc(k(42, 36), { x: 8, y: 0 }, { x: 0, y: -4 }, 0, Math.PI / 2),
      segment(k(42, 40), k(18, 40)), ellArc(k(18, 36), { x: 0, y: -4 }, { x: -8, y: 0 }, 0, Math.PI / 2),
      segment(k(10, 36), k(10, 14)), ellArc(k(18, 14), { x: -8, y: 0 }, { x: 0, y: 4 }, 0, Math.PI / 2),
    ];
    expect(deviation(ref, g)).toBeLessThanOrEqual(TOL_MM);
    const onlyRy = geom(imp(svg('<rect x="10" y="10" width="40" height="30" ry="5" fill="none" stroke="#000"/>')).doc);
    expect((onlyRy[0] as PolylineEntity).vertices).toHaveLength(8);
  });

  it('circles stay circles and ellipses stay ellipses', () => {
    const g = geom(imp(svg('<circle cx="20" cy="20" r="7.5" fill="none" stroke="#000"/><ellipse cx="40" cy="40" rx="12" ry="5" fill="none" stroke="#000"/>')).doc);
    expect(g.map((e) => e.type)).toEqual(['circle', 'ellipse']);
  });

  it('the tolerance holds at the chosen size: the same curve scaled up to 300 mm wide', () => {
    const text = svg('<path d="M 10 30 C 10 5 50 5 50 30" fill="none" stroke="#000"/>', 'viewBox="0 0 60 60"');
    const res = imp(text, { widthMm: 300 });
    const g = geom(res.doc);
    const s = 300 / 40; // the curve's own width (10 → 50) becomes 300 mm
    // Reference in CAD: the importer may place the drawing anywhere, so compare after aligning the start point.
    const pl = g[0] as PolylineEntity;
    const start = pl.vertices[0];
    const raw = cubic({ x: 10, y: 30 }, { x: 10, y: 5 }, { x: 50, y: 5 }, { x: 50, y: 30 });
    const p0 = raw(0);
    const ref: Curve = (t) => { const p = raw(t); return { x: start.x + (p.x - p0.x) * s, y: start.y - (p.y - p0.y) * s }; };
    expect(deviation([ref], g)).toBeLessThanOrEqual(TOL_MM);
    expect(res.sizeMm.width).toBeCloseTo(300, 6);
  });

  it('polygons that repeat their first point close without a doubled vertex', () => {
    const g = geom(imp(svg('<polygon points="10,10 50,10 50,40 10,10" fill="none" stroke="#000"/><path d="M 5 5 L 20 5 L 20 20 L 5 5 Z" fill="none" stroke="#000"/>')).doc);
    expect(g).toHaveLength(2);
    g.forEach(expectCleanClosed);
    expect((g[0] as PolylineEntity).vertices).toHaveLength(3);
    expect((g[1] as PolylineEntity).vertices).toHaveLength(3);
  });
});

describe('2 · transforms, groups, use/symbol, viewBox', () => {
  const drop = '<path d="M 10 30 C 10 5 50 5 50 30 S 10 55 10 30 Z" fill="none" stroke="#000"/>';
  const dropRef = (m: (p: P) => P): Curve[] => [
    cubic({ x: 10, y: 30 }, { x: 10, y: 5 }, { x: 50, y: 5 }, { x: 50, y: 30 }),
    cubic({ x: 50, y: 30 }, { x: 50, y: 55 }, { x: 10, y: 55 }, { x: 10, y: 30 }),
  ].map((c) => (t: number) => { const q = m(c(t)); return { x: q.x, y: 60 - q.y }; });

  const cases: Array<[string, string, (p: P) => P]> = [
    ['matrix', 'matrix(0.8 0.2 -0.3 0.9 5 4)', (p) => ({ x: 0.8 * p.x - 0.3 * p.y + 5, y: 0.2 * p.x + 0.9 * p.y + 4 })],
    ['rotate about a point', 'rotate(30 30 30)', (p) => {
      const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a);
      return { x: 30 + (p.x - 30) * c - (p.y - 30) * s, y: 30 + (p.x - 30) * s + (p.y - 30) * c };
    }],
    ['non-uniform scale', 'scale(0.5 1.2)', (p) => ({ x: p.x * 0.5, y: p.y * 1.2 })],
    ['skewX', 'skewX(20)', (p) => ({ x: p.x + Math.tan(Math.PI / 9) * p.y, y: p.y })],
    ['mirror', 'translate(60 0) scale(-1 1)', (p) => ({ x: 60 - p.x, y: p.y })],
  ];
  for (const [label, tf, m] of cases) {
    it(`${label}: the curve follows the transform within tolerance`, () => {
      const g = geom(imp(svg(`<g transform="${tf}">${drop}</g>`)).doc);
      expect(g).toHaveLength(1);
      expectCleanClosed(g[0]);
      expect(deviation(dropRef(m), g)).toBeLessThanOrEqual(TOL_MM);
    });
  }

  it('nested groups multiply their transforms', () => {
    const g = geom(imp(svg(`<g transform="translate(5 0)"><g transform="rotate(90 30 30)"><g transform="scale(0.5)">${drop}</g></g></g>`)).doc);
    const m = (p: P) => { const s = { x: p.x * 0.5, y: p.y * 0.5 }; const r = { x: 30 - (s.y - 30), y: 30 + (s.x - 30) }; return { x: r.x + 5, y: r.y }; };
    expect(deviation(dropRef(m), g)).toBeLessThanOrEqual(TOL_MM);
  });

  it('a circle under skew becomes an exact ellipse; under a mirror it stays a circle', () => {
    const skew = geom(imp(svg('<circle cx="30" cy="30" r="10" transform="skewX(30)" fill="none" stroke="#000"/>')).doc);
    expect(skew).toHaveLength(1);
    expect(skew[0].type).toBe('ellipse');
    const t = Math.tan(Math.PI / 6);
    const ref: Curve = (u) => { const a = u * 2 * Math.PI; const x = 30 + 10 * Math.cos(a), y = 30 + 10 * Math.sin(a); return { x: x + t * y, y: 60 - y }; };
    expect(deviation([ref], skew)).toBeLessThanOrEqual(EXACT);
    const mirrored = geom(imp(svg('<circle cx="20" cy="30" r="10" transform="scale(-1 1) translate(-60 0)" fill="none" stroke="#000"/>')).doc);
    expect(mirrored[0].type).toBe('circle');
  });

  it('use with href and xlink:href instantiates defs at x/y, and symbol viewBox scales into the use box', () => {
    const body = `<defs><path id="drop" d="M 10 30 C 10 5 50 5 50 30 S 10 55 10 30 Z" fill="none" stroke="#000"/>
      <symbol id="sym" viewBox="0 0 60 60"><circle cx="30" cy="30" r="20" fill="none" stroke="#000"/></symbol></defs>
      <use href="#drop" x="2" y="3"/><use xlink:href="#drop" transform="scale(0.5)"/>
      <use href="#sym" x="0" y="0" width="30" height="30"/>`;
    const res = imp(svg(body));
    const g = geom(res.doc);
    expect(g.map((e) => e.type).sort()).toEqual(['circle', 'polyline', 'polyline']);
    const polys = g.filter((e) => e.type === 'polyline');
    expect(deviation(dropRef((p) => ({ x: p.x + 2, y: p.y + 3 })), [polys[0]])).toBeLessThanOrEqual(TOL_MM);
    expect(deviation(dropRef((p) => ({ x: p.x * 0.5, y: p.y * 0.5 })), [polys[1]])).toBeLessThanOrEqual(TOL_MM);
    const c = g.find((e) => e.type === 'circle');
    if (c?.type === 'circle') {
      expect(c.radius).toBeCloseTo(10, 9);
      expect(c.center.x).toBeCloseTo(15, 9);
      expect(c.center.y).toBeCloseTo(60 - 15, 9);
    }
    // Nothing from <defs> or <symbol> is drawn on its own.
    expect(g).toHaveLength(3);
  });

  it('viewBox with preserveAspectRatio meet, slice and none maps onto the physical size', () => {
    const body = '<rect x="0" y="0" width="100" height="50" fill="none" stroke="#000"/>';
    const box = (par: string) => {
      const e = geom(imp(svg(body, `width="80mm" height="80mm" viewBox="0 0 100 50" preserveAspectRatio="${par}"`)).doc)[0] as PolylineEntity;
      const xs = e.vertices.map((v) => v.x), ys = e.vertices.map((v) => v.y);
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    };
    const meet = box('xMidYMid meet');
    expect(meet.maxX - meet.minX).toBeCloseTo(80, 6);
    expect(meet.maxY - meet.minY).toBeCloseTo(40, 6);
    expect(meet.minY).toBeCloseTo(20, 6);
    const none = box('none');
    expect(none.maxY - none.minY).toBeCloseTo(80, 6);
    const slice = box('xMinYMin slice');
    expect(slice.maxX - slice.minX).toBeCloseTo(160, 6);
    expect(slice.maxY).toBeCloseTo(80, 6);
  });
});

describe('3 · size in mm before insertion', () => {
  const rect = '<rect x="0" y="0" width="100" height="40" fill="none" stroke="#000"/>';
  const width = (text: string, opts: Parameters<typeof importSvgToCadDocument>[2] = {}) => imp(text, opts).sizeMm.width;

  it('uses the physical size the file states: mm, cm, in, pt', () => {
    for (const [w, mm] of [['50mm', 50], ['5cm', 50], ['2in', 50.8], ['144pt', 50.8]] as const) {
      const text = svg(rect, `width="${w}" height="20mm" viewBox="0 0 100 40" preserveAspectRatio="none"`);
      const info = inspectSvgSize(text);
      expect(info.physical).toBe(true);
      expect(info.widthMm).toBeCloseTo(mm, 6);
      expect(width(text)).toBeCloseTo(mm, 6);
      // A dpi choice does not change a file that states its own size.
      expect(width(text, { dpi: 72 })).toBeCloseTo(mm, 6);
    }
  });

  it('px and viewBox-only files default to 96 dpi and follow a chosen dpi', () => {
    const px = svg(rect, 'width="192px" height="76.8px" viewBox="0 0 100 40"');
    expect(inspectSvgSize(px).physical).toBe(false);
    expect(width(px)).toBeCloseTo(50.8, 6);
    expect(width(px, { dpi: 72 })).toBeCloseTo((192 * 25.4) / 72, 6);
    const vbOnly = svg('<rect x="0" y="0" width="192" height="96" fill="none" stroke="#000"/>', 'viewBox="0 0 192 96"');
    const info = inspectSvgSize(vbOnly);
    expect(info.physical).toBe(false);
    expect(info.dpi).toBe(96);
    expect(info.widthMm).toBeCloseTo(50.8, 6);
    expect(width(vbOnly, { dpi: 300 })).toBeCloseTo((192 * 25.4) / 300, 6);
  });

  it('a typed width scales the drawing uniformly', () => {
    const text = svg(rect, 'viewBox="0 0 100 40"');
    const res = imp(text, { widthMm: 120 });
    expect(res.sizeMm.width).toBeCloseTo(120, 6);
    expect(res.sizeMm.height).toBeCloseTo(48, 6);
  });

  it('an inch drawing gets the true size in inches', () => {
    const text = svg(rect, 'width="50.8mm" height="20.32mm" viewBox="0 0 100 40"');
    const res = importSvgToCadDocument(text, 'inch', { targetUnits: 'in' });
    const e = geom(res.doc)[0] as PolylineEntity;
    const xs = e.vertices.map((v) => v.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2, 9);
    expect(res.sizeMm.width).toBeCloseTo(50.8, 6);
  });

  it('the inch drawing keeps the 0.01 mm tolerance (0.01 / 25.4 in)', () => {
    const text = svg('<path d="M 10 30 C 10 5 50 5 50 30" fill="none" stroke="#000"/>');
    const g = geom(importSvgToCadDocument(text, 'inch', { targetUnits: 'in' }).doc);
    const ref = [flipY(60, cubic({ x: 10, y: 30 }, { x: 10, y: 5 }, { x: 50, y: 5 }, { x: 50, y: 30 }), 1 / 25.4)];
    expect(deviation(ref, g)).toBeLessThanOrEqual(TOL_MM / 25.4);
  });
});

describe('4 · what is not brought in is counted', () => {
  it('counts fills, gradients, images, masks, clip paths, text on a path, foreign objects and scripts', () => {
    const body = `<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient>
        <mask id="m"><rect width="10" height="10" fill="#fff"/></mask><clipPath id="c"><rect width="5" height="5"/></clipPath></defs>
      <script>window.__svgRan = 1</script>
      <rect x="1" y="1" width="10" height="10"/>
      <circle cx="20" cy="20" r="5" fill="#ff0000"/>
      <path d="M 30 30 L 40 30 L 40 40 Z" fill="url(#g)"/>
      <path d="M 1 50 L 10 50" fill="none" stroke="#000" mask="url(#m)"/>
      <path d="M 1 55 L 10 55" fill="none" stroke="#000" clip-path="url(#c)"/>
      <image href="data:image/png;base64,AAAA" width="5" height="5"/><image href="logo.png" width="5" height="5"/>
      <text x="5" y="5"><textPath href="#p">curved</textPath></text>
      <foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>`;
    const res = imp(svg(body));
    expect(res.skipped).toMatchObject({ fills: 0, gradients: 1, images: 2, masks: 1, clipPaths: 0, textPaths: 1, foreignObjects: 1, scripts: 1 });
    expect(res.fillCount).toBe(2);
    expect(geom(res.doc).map(e => e.type)).toEqual(['hatch', 'hatch', 'line']);
  });
});

describe('5 · large files', () => {
  it('5,000 curved paths import within the time budget and stay one contour each', () => {
    const parts: string[] = [];
    for (let i = 0; i < 5000; i++) {
      const x = (i % 100) * 6, y = Math.floor(i / 100) * 6;
      parts.push(`<path d="M ${x} ${y + 3} c 0 -2 5 -2 5 0 s -5 2 -5 0 z" fill="none" stroke="#000"/>`);
    }
    const text = svg(parts.join(''), 'width="600mm" height="300mm" viewBox="0 0 600 300"');
    const t0 = cpuNow();
    const res = imp(text);
    const ms = cpuNow() - t0;
    expect(res.doc.entities).toHaveLength(5000);
    expect(res.warnings.filter((w) => /cap|truncat/i.test(w))).toEqual([]);
    expect(ms).toBeLessThan(4000);
  });
});

describe('6 · SVG written by Desk2D comes back with the same sizes and object types', () => {
  it('lines, circles, arcs, bulged polylines and ellipses round-trip', () => {
    const doc = createBlankDocument('rt', 'mm');
    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
    doc.layers.push({ name: 'CUT', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc.entities = [
      { ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 40, y: 10 } },
      { ...base, id: 'a', type: 'arc', center: { x: 60, y: 20 }, radius: 10, startAngle: 0.3, endAngle: 2.2 },
      { ...base, id: 'p', type: 'polyline', closed: true, vertices: [{ x: 70, y: 0 }, { x: 90, y: 0, bulge: 0.5 }, { x: 90, y: 15 }, { x: 70, y: 15, bulge: -0.3 }] },
      { ...base, id: 'o', type: 'polyline', closed: false, vertices: [{ x: 0, y: 50 }, { x: 10, y: 55, bulge: 0.2 }, { x: 20, y: 50 }] },
      { ...base, id: 'e', type: 'ellipse', center: { x: 40, y: 60 }, rx: 12, ry: 5, rotation: 0.4 },
      // Last, on its own layer: the export groups by layer, so this keeps the order comparable.
      { ...base, id: 'c', type: 'circle', center: { x: 20, y: 30 }, radius: 7.5, layer: 'CUT' },
    ] as CadEntity[];
    const text = exportDocumentToSvg(doc, { theme: 'light', background: true });
    const res = imp(text);
    const back = res.doc.entities;
    expect(back.map((e) => e.type)).toEqual(doc.entities.map((e) => e.type));
    for (let i = 0; i < doc.entities.length; i++) {
      const want = doc.entities[i];
      const got = back[i];
      for (const p of sampleEntity(want)) expect(distToEntity(p, got)).toBeLessThan(1e-3);
      for (const p of sampleEntity(got)) expect(distToEntity(p, want)).toBeLessThan(1e-3);
    }
    expect(back.find((e) => e.type === 'circle')?.layer).toBe('CUT');
    expect(res.sizeMm.width).toBeGreaterThan(0);
  });
});

describe('the chosen object type survives .f2d, DXF and DWG', () => {
  const text = svg('<path d="M 10 30 C 10 5 50 5 50 30 S 10 55 10 30 Z" fill="none" stroke="#000"/><circle cx="30" cy="30" r="5" fill="none" stroke="#000"/>');
  it('keeps bulges in .f2d and DXF LWPOLYLINE and is not simplified in DWG', () => {
    const res = imp(text);
    const pl = res.doc.entities.find((e) => e.type === 'polyline') as PolylineEntity;
    const reread = deserializeProject(serializeProject(res.doc), 'rt.f2d');
    const pl2 = reread.entities.find((e) => e.type === 'polyline') as PolylineEntity;
    expect(pl2.vertices.map((v) => v.bulge ?? 0)).toEqual(pl.vertices.map((v) => v.bulge ?? 0));
    const dxf = writeDxf(res.doc);
    expect(dxf).toMatch(/\nLWPOLYLINE\r?\n/);
    expect(dxf).toMatch(/\n\s*42\r?\n/);
    expect(dxf).toMatch(/\nCIRCLE\r?\n/);
    const dwg = writeDwgR2000WithReport(res.doc);
    expect(dwg.simplified).toEqual({});
  });
});

describe('untrusted files', () => {
  it('never fetches external references and never runs scripts', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const body = `<script>globalThis.__svgRan = 1</script><g onload="globalThis.__svgRan = 2">
      <image href="https://example.invalid/x.png" width="5" height="5"/>
      <use href="https://example.invalid/a.svg#b"/><use xlink:href="other.svg#c"/>
      <rect x="1" y="1" width="5" height="5" fill="none" stroke="#000"/></g>`;
    const res = imp(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///nothing">]>${svg(body)}`);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((globalThis as Record<string, unknown>).__svgRan).toBeUndefined();
    expect(res.skipped.externalRefs).toBe(3);
    expect(res.skipped.scripts).toBe(1);
    expect(geom(res.doc)).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('self-referencing and exponential use chains stop quickly', () => {
    let defs = '<g id="u0"><rect width="1" height="1" fill="none" stroke="#000"/></g>';
    for (let i = 1; i <= 30; i++) defs += `<g id="u${i}"><use href="#u${i - 1}"/><use href="#u${i - 1}" x="1"/></g>`;
    const text = svg(`<defs>${defs}<g id="self"><use href="#self"/></g></defs><use href="#u30"/><use href="#self"/>`);
    const t0 = cpuNow();
    const res = imp(text);
    expect(cpuNow() - t0).toBeLessThan(3000);
    expect(res.doc.entities.length).toBeLessThanOrEqual(50000);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

it('only adds the fallback layer for ungrouped geometry and preserves explicit layers', () => {
  const line = '<line x2="20" stroke="#189fc2"/>';
  const group = '<g id="Logo">' + line + '</g>';
  const read = (content: string) => svgImport.importSvgToCadDocument('<svg>' + content + '</svg>');
  const grouped = read(group);
  expect(grouped.doc.entities.map(e => e.layer)).toEqual(['Logo']);
  expect(grouped.layersCreated).toEqual(['Logo']);
  expect(grouped.doc.layers.some(l => l.name === 'SVG_IMPORT')).toBe(false);
  expect(read(group + line).layersCreated.sort()).toEqual(['Logo', 'SVG_IMPORT']);
  expect(read('<g id="SVG_IMPORT"></g>' + group).layersCreated).toContain('SVG_IMPORT');
});
