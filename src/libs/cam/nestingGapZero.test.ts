import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { nestParts2D, type NestOptions, type NestResult, type NestSheetContour } from './nestingEngine';

// ============================================================================
// Independent Exact Polygon Intersection-Area Oracle (zero engine helpers!)
// ============================================================================

type P = { x: number; y: number };
type PolyVertex = { x: number; y: number; bulge?: number };

const AREA_TOL = 1e-3; // 0.001 mm²: allows chordal/float rounding, catches any real overlap or protrusion

function signedArea(ring: readonly P[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s * 0.5;
}

function ensureCCW(ring: readonly P[]): P[] {
  const clean: P[] = [];
  for (const p of ring) {
    if (clean.length === 0 || Math.hypot(p.x - clean[clean.length - 1].x, p.y - clean[clean.length - 1].y) > 1e-9) {
      clean.push({ x: p.x, y: p.y });
    }
  }
  while (clean.length > 2 && Math.hypot(clean[0].x - clean[clean.length - 1].x, clean[0].y - clean[clean.length - 1].y) <= 1e-9) {
    clean.pop();
  }
  return signedArea(clean) < 0 ? clean.reverse() : clean;
}

function cross2(o: P, a: P, b: P): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function pointInTriangle(p: P, a: P, b: P, c: P): boolean {
  const c1 = cross2(a, b, p);
  const c2 = cross2(b, c, p);
  const c3 = cross2(c, a, p);
  return c1 >= -1e-11 && c2 >= -1e-11 && c3 >= -1e-11;
}

/** Ear-clipping triangulation of any simple CCW polygon (convex or concave). */
function triangulateCCW(poly: readonly P[]): Array<[P, P, P]> {
  const verts = poly.map((p) => ({ x: p.x, y: p.y }));
  const tris: Array<[P, P, P]> = [];
  let guard = verts.length * verts.length + 16;
  while (verts.length > 3 && guard-- > 0) {
    let clipped = false;
    const n = verts.length;
    for (let i = 0; i < n; i++) {
      const prev = verts[(i - 1 + n) % n];
      const curr = verts[i];
      const next = verts[(i + 1) % n];
      const cr = cross2(prev, curr, next);
      if (Math.abs(cr) <= 1e-12) {
        // Collinear vertex — drop it directly
        verts.splice(i, 1);
        clipped = true;
        break;
      }
      if (cr < 0) continue; // reflex vertex
      let containsAny = false;
      for (let k = 0; k < n; k++) {
        if (k === (i - 1 + n) % n || k === i || k === (i + 1) % n) continue;
        if (pointInTriangle(verts[k], prev, curr, next)) {
          containsAny = true;
          break;
        }
      }
      if (!containsAny) {
        tris.push([prev, curr, next]);
        verts.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (verts.length === 3 && cross2(verts[0], verts[1], verts[2]) > 1e-12) {
    tris.push([verts[0], verts[1], verts[2]]);
  }
  return tris;
}

/** Exact Sutherland-Hodgman intersection area of two CCW triangles. */
function triangleIntersectionArea(t1: [P, P, P], t2: [P, P, P]): number {
  const minX1 = Math.min(t1[0].x, t1[1].x, t1[2].x);
  const maxX1 = Math.max(t1[0].x, t1[1].x, t1[2].x);
  const minY1 = Math.min(t1[0].y, t1[1].y, t1[2].y);
  const maxY1 = Math.max(t1[0].y, t1[1].y, t1[2].y);
  const minX2 = Math.min(t2[0].x, t2[1].x, t2[2].x);
  const maxX2 = Math.max(t2[0].x, t2[1].x, t2[2].x);
  const minY2 = Math.min(t2[0].y, t2[1].y, t2[2].y);
  const maxY2 = Math.max(t2[0].y, t2[1].y, t2[2].y);
  if (maxX1 <= minX2 || maxX2 <= minX1 || maxY1 <= minY2 || maxY2 <= minY1) return 0;

  let subject: P[] = [t1[0], t1[1], t1[2]];
  for (let e = 0; e < 3; e++) {
    const a = t2[e];
    const b = t2[(e + 1) % 3];
    const out: P[] = [];
    const n = subject.length;
    if (n === 0) return 0;
    for (let i = 0; i < n; i++) {
      const curr = subject[i];
      const next = subject[(i + 1) % n];
      const dCurr = cross2(a, b, curr);
      const dNext = cross2(a, b, next);
      const currIn = dCurr >= 0;
      const nextIn = dNext >= 0;
      if (currIn && nextIn) {
        out.push(next);
      } else if (currIn && !nextIn) {
        const denom = dCurr - dNext;
        if (Math.abs(denom) > 1e-18) {
          const t = dCurr / denom;
          out.push({ x: curr.x + t * (next.x - curr.x), y: curr.y + t * (next.y - curr.y) });
        }
      } else if (!currIn && nextIn) {
        const denom = dCurr - dNext;
        if (Math.abs(denom) > 1e-18) {
          const t = dCurr / denom;
          out.push({ x: curr.x + t * (next.x - curr.x), y: curr.y + t * (next.y - curr.y) });
        }
        out.push(next);
      }
    }
    subject = out;
  }
  return subject.length >= 3 ? Math.max(0, signedArea(subject)) : 0;
}

interface TriPoly {
  ring: P[];
  tris: Array<[P, P, P]>;
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function buildTriPoly(pts: readonly P[]): TriPoly {
  const ring = ensureCCW(pts);
  const tris = triangulateCCW(ring);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { ring, tris, area: Math.abs(signedArea(ring)), minX, minY, maxX, maxY };
}

function polyIntersectionArea(a: TriPoly, b: TriPoly): number {
  if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) return 0;
  let total = 0;
  for (const ta of a.tris) {
    for (const tb of b.tris) {
      total += triangleIntersectionArea(ta, tb);
    }
  }
  return total;
}

interface PlacedShape {
  sheetIndex: number;
  outer: TriPoly;
  holes: TriPoly[];
}

function sampleArcPoints(c: P, r: number, a0: number, sweep: number, sag = 0.02): P[] {
  const step = r > sag ? 2 * Math.acos(Math.max(-1, 1 - sag / r)) : Math.PI / 8;
  const n = Math.max(4, Math.min(96, Math.ceil(Math.abs(sweep) / step)));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

function sampleEntityRing(ent: CadEntity): P[] | null {
  if (ent.type === 'circle') {
    return sampleArcPoints(ent.center, ent.radius, 0, Math.PI * 2).slice(0, -1);
  }
  if (ent.type === 'polyline' && ent.closed && ent.vertices.length >= 3) {
    const verts = ent.vertices;
    const out: P[] = [{ x: verts[0].x, y: verts[0].y }];
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      const bu = a.bulge ?? 0;
      if (Math.abs(bu) < 1e-12) {
        out.push({ x: b.x, y: b.y });
        continue;
      }
      const theta = 4 * Math.atan(bu);
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      if (chord <= 1e-12) continue;
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const h = r * Math.cos(Math.abs(theta) / 2);
      const ux = (b.x - a.x) / chord;
      const uy = (b.y - a.y) / chord;
      const side = bu > 0 ? 1 : -1;
      const c = { x: mx - uy * h * side, y: my + ux * h * side };
      const a0 = Math.atan2(a.y - c.y, a.x - c.x);
      const arcPts = sampleArcPoints(c, r, a0, theta);
      arcPts[arcPts.length - 1] = { x: b.x, y: b.y };
      out.push(...arcPts.slice(1));
    }
    return out.slice(0, -1);
  }
  return null;
}

/** Extract emitted shapes from `res.addedEntities` (actual CAD output, not previewOuter). */
function extractPlacedShapes(res: NestResult): PlacedShape[] {
  const byId = new Map<string, CadEntity>();
  for (const e of res.addedEntities) byId.set(e.id, e);
  const shapes: PlacedShape[] = [];
  for (const pl of res.placements) {
    const rings: TriPoly[] = [];
    for (const eid of pl.placedEntityIds) {
      const ent = byId.get(eid);
      if (!ent) continue;
      const pts = sampleEntityRing(ent);
      if (pts && pts.length >= 3) rings.push(buildTriPoly(pts));
    }
    if (rings.length === 0) continue;
    rings.sort((a, b) => b.area - a.area);
    shapes.push({ sheetIndex: pl.sheetIndex, outer: rings[0], holes: rings.slice(1) });
  }
  return shapes;
}

/** Exact solid-to-solid overlap area between two placed parts (accounts for holes!). */
function solidOverlapArea(a: PlacedShape, b: PlacedShape): number {
  const oo = polyIntersectionArea(a.outer, b.outer);
  if (oo <= 0) return 0;
  let overlap = oo;
  for (const ha of a.holes) overlap -= polyIntersectionArea(ha, b.outer);
  for (const hb of b.holes) overlap -= polyIntersectionArea(a.outer, hb);
  for (const ha of a.holes) {
    for (const hb of b.holes) {
      overlap += polyIntersectionArea(ha, hb);
    }
  }
  return Math.max(0, overlap);
}

/** Independent audit of a nesting result: total pairwise overlap area & max pair overlap on every sheet. */
function auditNestArea(
  res: NestResult,
  opts?: {
    sheetMargin?: number;
    remnant?: NestSheetContour;
  },
): {
  overlapPairs: number;
  maxOverlapArea: number;
  totalOverlapArea: number;
  outOfBoundsParts: number;
  maxProtrusionArea: number;
} {
  const shapes = extractPlacedShapes(res);
  let overlapPairs = 0;
  let maxOverlapArea = 0;
  let totalOverlapArea = 0;

  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      if (shapes[i].sheetIndex !== shapes[j].sheetIndex) continue;
      const area = solidOverlapArea(shapes[i], shapes[j]);
      if (area > AREA_TOL) {
        overlapPairs++;
        totalOverlapArea += area;
        if (area > maxOverlapArea) maxOverlapArea = area;
      }
    }
  }

  let outOfBoundsParts = 0;
  let maxProtrusionArea = 0;
  if (opts?.remnant) {
    const remOuter = buildTriPoly(opts.remnant.outer);
    const remHoles = opts.remnant.holes.map((h) => buildTriPoly(h));
    for (const s of shapes) {
      const insideArea = polyIntersectionArea(s.outer, remOuter);
      let protrusion = Math.max(0, s.outer.area - insideArea);
      for (const rh of remHoles) {
        protrusion += polyIntersectionArea(s.outer, rh);
      }
      if (protrusion > AREA_TOL) {
        outOfBoundsParts++;
        if (protrusion > maxProtrusionArea) maxProtrusionArea = protrusion;
      }
    }
  } else {
    const m = opts?.sheetMargin ?? res.effectiveMargin;
    for (const s of shapes) {
      const sh = res.sheets[s.sheetIndex];
      if (!sh) continue;
      const boxPoly = buildTriPoly([
        { x: sh.originX + m, y: sh.originY + m },
        { x: sh.originX + sh.width - m, y: sh.originY + m },
        { x: sh.originX + sh.width - m, y: sh.originY + sh.height - m },
        { x: sh.originX + m, y: sh.originY + sh.height - m },
      ]);
      const insideArea = polyIntersectionArea(s.outer, boxPoly);
      const protrusion = Math.max(0, s.outer.area - insideArea);
      if (protrusion > AREA_TOL) {
        outOfBoundsParts++;
        if (protrusion > maxProtrusionArea) maxProtrusionArea = protrusion;
      }
    }
  }

  return { overlapPairs, maxOverlapArea, totalOverlapArea, outOfBoundsParts, maxProtrusionArea };
}

// ============================================================================
// Synthetic Test Geometry Builders
// ============================================================================

function makeDoc(): CadDocument {
  return createBlankDocument('gap0-test', 'mm');
}

function addPoly(doc: CadDocument, pts: PolyVertex[], offsetX = 0, offsetY = 0): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    layer: '0',
    type: 'polyline',
    closed: true,
    vertices: pts.map((v) => ({
      x: v.x + offsetX,
      y: v.y + offsetY,
      ...(v.bulge ? { bulge: v.bulge } : {}),
    })),
  } as CadEntity);
  return id;
}

function addRect(doc: CadDocument, w: number, h: number, offsetX = 0, offsetY = 0): string {
  return addPoly(
    doc,
    [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ],
    offsetX,
    offsetY,
  );
}

function addCircle(doc: CadDocument, r: number, cx = 0, cy = 0): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    layer: '0',
    type: 'circle',
    center: { x: cx, y: cy },
    radius: r,
  } as CadEntity);
  return id;
}

const T_PTS: PolyVertex[] = [
  { x: 50, y: 0 },
  { x: 90, y: 0 },
  { x: 90, y: 70 },
  { x: 140, y: 70 },
  { x: 140, y: 100 },
  { x: 0, y: 100 },
  { x: 0, y: 70 },
  { x: 50, y: 70 },
];

const L_PTS: PolyVertex[] = [
  { x: 0, y: 0 },
  { x: 120, y: 0 },
  { x: 120, y: 30 },
  { x: 30, y: 30 },
  { x: 30, y: 120 },
  { x: 0, y: 120 },
];

const U_PTS: PolyVertex[] = [
  { x: 0, y: 0 },
  { x: 150, y: 0 },
  { x: 150, y: 100 },
  { x: 125, y: 100 },
  { x: 125, y: 25 },
  { x: 25, y: 25 },
  { x: 25, y: 100 },
  { x: 0, y: 100 },
];

const Z_PTS: PolyVertex[] = [
  { x: 0, y: 0 },
  { x: 90, y: 0 },
  { x: 90, y: 60 },
  { x: 150, y: 60 },
  { x: 150, y: 90 },
  { x: 60, y: 90 },
  { x: 60, y: 30 },
  { x: 0, y: 30 },
];

function mirrorX(pts: readonly PolyVertex[]): PolyVertex[] {
  const maxX = Math.max(...pts.map((p) => p.x));
  return [...pts].reverse().map((p) => ({ x: maxX - p.x, y: p.y, ...(p.bulge ? { bulge: -p.bulge } : {}) }));
}

function rotatePtsDeg(pts: readonly PolyVertex[], deg: number): PolyVertex[] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return pts.map((p) => ({
    x: Number((p.x * c - p.y * s).toFixed(9)),
    y: Number((p.x * s + p.y * c).toFixed(9)),
    ...(p.bulge ? { bulge: p.bulge } : {}),
  }));
}

// ============================================================================
// Tests: Zero-Gap (spacing = 0) Non-Overlap, Common-Line Cuts & Exact-Fit Holes
// ============================================================================

describe('2D Nesting with gap 0 (spacing = 0, kerf = 0)', () => {
  it('repro #176: 4 identical T-profiles (140×100) with gap 0 never overlap', () => {
    const doc = makeDoc();
    const tId = addPoly(doc, T_PTS);
    for (const margin of [0, 5]) {
      for (const rots of [[0, 90, 180, 270], [0], [90], [180]]) {
        const res = nestParts2D(doc, [tId], {
          sheetWidth: 3000,
          sheetHeight: 1500,
          spacing: 0,
          kerfAllowance: 0,
          sheetMargin: margin,
          allowedRotationsDeg: rots,
          quantities: { [tId]: 4 },
          quality: 'fast',
          timeBudgetMs: 1500,
        });
        expect(res.placedCount).toBe(4);
        const audit = auditNestArea(res, { sheetMargin: margin });
        expect(audit.overlapPairs, `T×4 margin=${margin} rots=${rots.join(',')}`).toBe(0);
        expect(audit.maxOverlapArea).toBeLessThanOrEqual(AREA_TOL);
        expect(audit.outOfBoundsParts).toBe(0);
      }
    }
  });

  it('repro #176: 4 identical L-profiles (120×120) with gap 0 never overlap', () => {
    const doc = makeDoc();
    const lId = addPoly(doc, L_PTS);
    for (const margin of [0, 5]) {
      for (const rots of [[0, 90, 180, 270], [0], [90], [180]]) {
        const res = nestParts2D(doc, [lId], {
          sheetWidth: 3000,
          sheetHeight: 1500,
          spacing: 0,
          kerfAllowance: 0,
          sheetMargin: margin,
          allowedRotationsDeg: rots,
          quantities: { [lId]: 4 },
          quality: 'balanced',
          timeBudgetMs: 2000,
        });
        expect(res.placedCount).toBe(4);
        const audit = auditNestArea(res, { sheetMargin: margin });
        expect(audit.overlapPairs, `L×4 margin=${margin} rots=${rots.join(',')}`).toBe(0);
        expect(audit.outOfBoundsParts).toBe(0);
      }
    }
  });

  it('4 U-profiles and 4 Z-profiles with gap 0 never overlap', () => {
    for (const [label, pts] of [
      ['U', U_PTS],
      ['Z', Z_PTS],
    ] as const) {
      const doc = makeDoc();
      const id = addPoly(doc, pts);
      const res = nestParts2D(doc, [id], {
        sheetWidth: 3000,
        sheetHeight: 1500,
        spacing: 0,
        kerfAllowance: 0,
        sheetMargin: 0,
        allowedRotationsDeg: [0, 90, 180, 270],
        quantities: { [id]: 4 },
        quality: 'balanced',
        timeBudgetMs: 2000,
      });
      expect(res.placedCount).toBe(4);
      const audit = auditNestArea(res, { sheetMargin: 0 });
      expect(audit.overlapPairs, `${label}×4`).toBe(0);
      expect(audit.outOfBoundsParts).toBe(0);
    }
  });

  it('mixed concave shapes (L, U, T, Z, rectangles) with gap 0 never overlap', () => {
    const doc = makeDoc();
    const lId = addPoly(doc, L_PTS, 0, 0);
    const uId = addPoly(doc, U_PTS, 300, 0);
    const tId = addPoly(doc, T_PTS, 600, 0);
    const zId = addPoly(doc, Z_PTS, 900, 0);
    const rId = addRect(doc, 100, 60, 1200, 0);
    const res = nestParts2D(doc, [lId, uId, tId, zId, rId], {
      sheetWidth: 1500,
      sheetHeight: 1000,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [lId]: 3, [uId]: 3, [tId]: 3, [zId]: 3, [rId]: 4 },
      quality: 'balanced',
      timeBudgetMs: 3000,
    });
    expect(res.placedCount).toBe(16);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('pre-rotated (90° / 180°) and mirrored concave profiles with gap 0 never overlap', () => {
    const doc = makeDoc();
    const ids = [
      addPoly(doc, rotatePtsDeg(T_PTS, 90), 0, 0),
      addPoly(doc, rotatePtsDeg(T_PTS, 180), 300, 0),
      addPoly(doc, mirrorX(L_PTS), 600, 0),
      addPoly(doc, mirrorX(Z_PTS), 900, 0),
    ];
    const quantities: Record<string, number> = {};
    for (const id of ids) quantities[id] = 3;
    const res = nestParts2D(doc, ids, {
      sheetWidth: 2000,
      sheetHeight: 1000,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities,
      quality: 'balanced',
      timeBudgetMs: 2500,
    });
    expect(res.placedCount).toBe(12);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('parts with arcs (bulge slots, concave arc notch, discs) with gap 0 never overlap', () => {
    const doc = makeDoc();
    const slot: PolyVertex[] = [
      { x: 20, y: 0 },
      { x: 180, y: 0, bulge: 1 },
      { x: 180, y: 40 },
      { x: 20, y: 40, bulge: 1 },
    ];
    const notchedArc: PolyVertex[] = [
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 80, bulge: -0.35 },
      { x: 0, y: 80 },
    ];
    const sId = addPoly(doc, slot, 0, 0);
    const nId = addPoly(doc, notchedArc, 300, 0);
    const cId = addCircle(doc, 40, 600, 40);
    const tId = addPoly(doc, T_PTS, 800, 0);
    const res = nestParts2D(doc, [sId, nId, cId, tId], {
      sheetWidth: 1500,
      sheetHeight: 1000,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [sId]: 4, [nId]: 4, [cId]: 4, [tId]: 4 },
      quality: 'balanced',
      timeBudgetMs: 2500,
    });
    expect(res.placedCount).toBe(16);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('exact-fit part in hole: 100×100 part fits inside a 100×100 hole at gap 0, and a second copy does NOT stack on top', () => {
    const doc = makeDoc();
    const plate = addRect(doc, 300, 200, 0, 0);
    const hole = addRect(doc, 100, 100, 50, 50);
    const insertPart = addRect(doc, 100, 100, 500, 0);
    const res = nestParts2D(doc, [plate, hole, insertPart], {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowPartInHole: true,
      groupHoles: true,
      quantities: { [plate]: 1, [insertPart]: 2 },
      quality: 'balanced',
      timeBudgetMs: 2000,
    });
    expect(res.placedCount).toBe(3);
    const inHole = res.placements.filter((p) => p.nestedInHole);
    expect(inHole.length).toBe(1);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('exact-fit concave L-part in an identical L-shaped hole at gap 0 fits without stacking or protruding', () => {
    const doc = makeDoc();
    const plate = addRect(doc, 300, 300, 0, 0);
    const lHole = addPoly(doc, L_PTS, 50, 50);
    const lPart = addPoly(doc, L_PTS, 500, 0);
    const res = nestParts2D(doc, [plate, lHole, lPart], {
      sheetWidth: 700,
      sheetHeight: 400,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowPartInHole: true,
      groupHoles: true,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [plate]: 1, [lPart]: 2 },
      quality: 'balanced',
      timeBudgetMs: 2000,
    });
    expect(res.placedCount).toBe(3);
    expect(res.placements.some((p) => p.nestedInHole)).toBe(true);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('remnant sheet (sheetContour) with margin 0 and gap 0 keeps all L/T parts inside remnant and non-overlapping', () => {
    const doc = makeDoc();
    const tId = addPoly(doc, T_PTS, 0, 0);
    const lId = addPoly(doc, L_PTS, 300, 0);
    // Straight-edge L-shaped remnant with a rectangular cut-out
    const remnant: NestSheetContour = {
      outer: [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
        { x: 1000, y: 350 },
        { x: 500, y: 350 },
        { x: 500, y: 800 },
        { x: 0, y: 800 },
      ],
      holes: [
        [
          { x: 150, y: 450 },
          { x: 300, y: 450 },
          { x: 300, y: 600 },
          { x: 150, y: 600 },
        ],
      ],
    };
    const res = nestParts2D(doc, [tId, lId], {
      sheetWidth: 1000,
      sheetHeight: 800,
      sheetContour: remnant,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [tId]: 5, [lId]: 5 },
      quality: 'balanced',
      timeBudgetMs: 2500,
    });
    expect(res.placedCount).toBeGreaterThanOrEqual(8);
    const audit = auditNestArea(res, { remnant });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('common-line cuts: rectangles pack flush edge-to-edge on an exact-fit sheet with gap 0 and margin 0', () => {
    const doc = makeDoc();
    const rId = addRect(doc, 100, 50);
    // 4×4 = 16 rectangles of 100×50 fit an exact 400×200 sheet with 100% utilization at gap 0, margin 0
    const res = nestParts2D(doc, [rId], {
      sheetWidth: 400,
      sheetHeight: 200,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0],
      quantities: { [rId]: 16 },
      quality: 'fast',
      timeBudgetMs: 1500,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(16);
    expect(res.utilizationPct).toBe(100);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('common-line interlocking: two L-profiles interlock tighter than two bounding boxes at gap 0', () => {
    const doc = makeDoc();
    const lId = addPoly(doc, L_PTS);
    // Two 120×120 L-profiles (leg 30) interlock into 150×120 (impossible without shared touching edges!)
    const res = nestParts2D(doc, [lId], {
      sheetWidth: 160,
      sheetHeight: 120,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [lId]: 2 },
      quality: 'balanced',
      timeBudgetMs: 2000,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('Fill Sheet (fillSheet: true) with T-profiles and gap 0 never stacks or overlaps parts', () => {
    const doc = makeDoc();
    const tId = addPoly(doc, T_PTS);
    const res = nestParts2D(doc, [tId], {
      sheetWidth: 500,
      sheetHeight: 300,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      fillSheet: true,
      maxFillCopies: 40,
      quality: 'fast',
      timeBudgetMs: 1500,
      fillTimeBudgetMs: 2000,
    });
    expect(res.placedCount).toBeGreaterThanOrEqual(6);
    // Area bound: 500*300 = 150000, T area = 7000 -> at most 21 copies can ever fit!
    expect(res.placedCount).toBeLessThanOrEqual(21);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('fast fallback path (low timeBudgetMs) with many L/T profiles and gap 0 never overlaps', () => {
    const doc = makeDoc();
    const tId = addPoly(doc, T_PTS, 0, 0);
    const lId = addPoly(doc, L_PTS, 300, 0);
    const res = nestParts2D(doc, [tId, lId], {
      sheetWidth: 1000,
      sheetHeight: 600,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [tId]: 25, [lId]: 25 },
      quality: 'balanced',
      timeBudgetMs: 200,
    });
    expect(res.placedCount).toBe(50);
    const audit = auditNestArea(res, { sheetMargin: 0 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('multi-size rectangles, mixed large/small and inch/mm sizes with gap 0 never overlap and stay <= 100% utilization', () => {
    const doc = makeDoc();
    const r1 = addRect(doc, 200, 100, 0, 0);
    const r2 = addRect(doc, 150, 150, 300, 0);
    const r3 = addRect(doc, 300, 50, 600, 0);
    const r4 = addRect(doc, 80, 40, 1000, 0);
    const rIn = addRect(doc, 101.6, 50.8, 1200, 0); // 4×2 in in mm
    const rFt = addRect(doc, 304.8, 152.4, 1500, 0); // 1×0.5 ft in mm
    const ids = [r1, r2, r3, r4, rIn, rFt];
    const res = nestParts2D(doc, ids, {
      sheetWidth: 1200,
      sheetHeight: 800,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 5,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities: { [r1]: 4, [r2]: 3, [r3]: 4, [r4]: 6, [rIn]: 3, [rFt]: 2 },
      quality: 'balanced',
      timeBudgetMs: 2500,
    });
    expect(res.placedCount).toBe(22);
    expect(res.utilizationPct).toBeLessThanOrEqual(100);
    const audit = auditNestArea(res, { sheetMargin: 5 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('small parts nest inside larger holes at gap 0 (not 0 in-hole) with zero overlap', () => {
    const doc = makeDoc();
    const plates: string[] = [];
    const allIds: string[] = [];
    const quantities: Record<string, number> = {};
    for (let i = 0; i < 3; i++) {
      const ox = i * 400;
      const p = addRect(doc, 300, 200, ox, 0);
      const h1 = addRect(doc, 150, 100, ox + 20, 50);
      const h2 = addCircle(doc, 30, ox + 240, 100);
      plates.push(p);
      allIds.push(p, h1, h2);
      quantities[p] = 1;
    }
    const sq = addRect(doc, 40, 40, 2000, 0);
    const disc = addCircle(doc, 15, 2100, 50);
    allIds.push(sq, disc);
    quantities[sq] = 6;
    quantities[disc] = 4;

    const res = nestParts2D(doc, allIds, {
      sheetWidth: 3000,
      sheetHeight: 1500,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 5,
      allowPartInHole: true,
      groupHoles: true,
      allowedRotationsDeg: [0, 90, 180, 270],
      quantities,
      quality: 'balanced',
      timeBudgetMs: 2500,
    });
    expect(res.placedCount).toBe(13);
    const inHole = res.placements.filter((p) => p.nestedInHole);
    expect(inHole.length).toBeGreaterThanOrEqual(8);
    expect(res.utilizationPct).toBeLessThanOrEqual(100);
    const audit = auditNestArea(res, { sheetMargin: 5 });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });

  it('Fill Sheet on a remnant with gap 0 never exceeds 100% utilization and never overlaps', () => {
    const doc = makeDoc();
    const r1 = addRect(doc, 200, 100, 0, 0);
    const l1 = addPoly(doc, L_PTS, 300, 0);
    const remnant: NestSheetContour = {
      outer: [
        { x: 0, y: 0 },
        { x: 1500, y: 0 },
        { x: 1500, y: 400 },
        { x: 700, y: 400 },
        { x: 700, y: 1000 },
        { x: 0, y: 1000 },
      ],
      holes: [
        [
          { x: 250, y: 600 },
          { x: 450, y: 600 },
          { x: 450, y: 800 },
          { x: 250, y: 800 },
        ],
      ],
    };
    const res = nestParts2D(doc, [r1, l1], {
      sheetWidth: 1500,
      sheetHeight: 1000,
      sheetContour: remnant,
      spacing: 0,
      kerfAllowance: 0,
      sheetMargin: 5,
      fillSheet: true,
      maxFillCopies: 80,
      allowedRotationsDeg: [0, 90, 180, 270],
      quality: 'balanced',
      timeBudgetMs: 2000,
      fillTimeBudgetMs: 2500,
    });
    expect(res.placedCount).toBeGreaterThanOrEqual(10);
    expect(res.utilizationPct).toBeLessThanOrEqual(100);
    const audit = auditNestArea(res, { remnant });
    expect(audit.overlapPairs).toBe(0);
    expect(audit.outOfBoundsParts).toBe(0);
  });
});
