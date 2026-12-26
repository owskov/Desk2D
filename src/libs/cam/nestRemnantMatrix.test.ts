/**
 * K2 (nesting-pladerest): nesting on a remnant, measured against the remnant's true outline (arcs sampled finely here,
 * not with the engine's helpers): an L with a convex and a concave rounded corner, a hole and a slot, a round
 * offcut, the same L in inches, two remnants in one drawing, with edge margin, gap, kerf and rotation. No part may
 * leave the remnant, come closer to its edge or a cut-out than the margin, or lie in a cut-out; parts that cannot fit
 * are counted with a reason.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { distPointToSegment, pointInPolygon, type Point2D } from '@geom/index';
import { nestParts2D, type NestResult } from './nestingEngine';
import { resolveNestRemnant } from './nestRemnant';

type V = [number, number, number?];

/** Points along a polyline with bulges, every ≤ 0.25° of arc (independent of the engine's own sampling). */
function trueRing(vs: readonly V[], s = 1): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < vs.length; i++) {
    const [x1, y1, b = 0] = vs[i];
    const [x2, y2] = vs[(i + 1) % vs.length];
    const p1 = { x: x1 * s, y: y1 * s }, p2 = { x: x2 * s, y: y2 * s };
    out.push(p1);
    if (!b) continue;
    const c = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const theta = 4 * Math.atan(b);
    const nx = -(p2.y - p1.y) / c, ny = (p2.x - p1.x) / c;
    const off = ((c / 2) * (1 - b * b)) / (2 * b);
    const cx = (p1.x + p2.x) / 2 + nx * off, cy = (p1.y + p2.y) / 2 + ny * off;
    const r = Math.hypot(p1.x - cx, p1.y - cy);
    const a1 = Math.atan2(p1.y - cy, p1.x - cx);
    const n = Math.max(2, Math.ceil(Math.abs(theta) / ((0.25 * Math.PI) / 180)));
    for (let k = 1; k < n; k++) out.push({ x: cx + r * Math.cos(a1 + (theta * k) / n), y: cy + r * Math.sin(a1 + (theta * k) / n) });
  }
  return out;
}
const circleRing = (cx: number, cy: number, r: number): Point2D[] =>
  Array.from({ length: 1440 }, (_, k) => ({ x: cx + r * Math.cos((k / 1440) * 2 * Math.PI), y: cy + r * Math.sin((k / 1440) * 2 * Math.PI) }));

function ringDist(a: readonly Point2D[], b: readonly Point2D[]): number {
  let d = Infinity;
  for (const p of a) for (let j = 0; j < b.length; j++) d = Math.min(d, distPointToSegment(p, b[j], b[(j + 1) % b.length]));
  for (const p of b) for (let j = 0; j < a.length; j++) d = Math.min(d, distPointToSegment(p, a[j], a[(j + 1) % a.length]));
  return d;
}

/** Every part inside the true outline, at least `margin` from it and from every cut-out, `gap` apart. */
function audit(res: NestResult, outer: Point2D[], holes: Point2D[][], margin: number, gap: number) {
  expect(res.remnant).toBeDefined();
  expect(res.sheetsUsed).toBeLessThanOrEqual(1);
  const ox = res.sheets[0]?.originX ?? 0, oy = res.sheets[0]?.originY ?? 0;
  const local = (r: Point2D[]) => r.map((p) => ({ x: p.x - ox, y: p.y - oy }));
  const o = local(outer), hs = holes.map(local);
  // The sampled arc lies at most ~1e-5 of the radius off the true one; allow that and float noise.
  const tol = 1e-3 * margin;
  for (const pl of res.placements) {
    const part = pl.previewOuter;
    for (const p of part) expect(pointInPolygon(p, o), `${pl.partLabel} leaves the remnant`).toBe(true);
    expect(ringDist(part, o), `${pl.partLabel} closer than the margin to the edge`).toBeGreaterThanOrEqual(margin - tol);
    for (const h of hs) {
      expect(part.some((p) => pointInPolygon(p, h)), `${pl.partLabel} in a cut-out`).toBe(false);
      expect(pointInPolygon(h[0], part), `${pl.partLabel} covers a cut-out`).toBe(false);
      expect(ringDist(part, h), `${pl.partLabel} closer than the margin to a cut-out`).toBeGreaterThanOrEqual(margin - tol);
    }
  }
  for (let i = 0; i < res.placements.length; i++) {
    for (let j = i + 1; j < res.placements.length; j++) {
      expect(ringDist(res.placements[i].previewOuter, res.placements[j].previewOuter), 'gap between parts').toBeGreaterThanOrEqual(gap - tol);
    }
  }
}

function drawing(units: 'mm' | 'in' = 'mm') {
  const doc = createBlankDocument('remnant-matrix', units);
  const add = (e: CadEntity) => (doc.entities.push(e), e);
  const pline = (vs: readonly V[], s = 1) =>
    add({ ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: vs.map(([x, y, b]) => (b ? { x: x * s, y: y * s, bulge: b } : { x: x * s, y: y * s })) });
  const circle = (cx: number, cy: number, r: number) => add({ ...makeBaseProps(doc), id: createId(), type: 'circle', center: { x: cx, y: cy }, radius: r });
  const rect = (x: number, y: number, w: number, h: number) => pline([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  return { doc, pline, circle, rect };
}

/** L 520 × 360 (notch 220 × 150), a convex R50 corner bottom right and a concave R40 corner in the notch. */
const L: V[] = [[0, 0], [470, 0, 0.41421356], [520, 50], [520, 210], [340, 210, -0.41421356], [300, 250], [300, 360], [0, 360]];
const SLOT: V[] = [[60, 60], [140, 60, 1], [140, 90], [60, 90, 1]];

function nestOn(doc: CadDocument, remnantId: string, partIds: string[], opts: Record<string, unknown>) {
  const r = resolveNestRemnant(doc, remnantId);
  if (!r.ok) throw new Error(`remnant not resolved: ${JSON.stringify(r)}`);
  return { r, res: nestParts2D(doc, partIds, { sheetWidth: 0, sheetHeight: 0, quality: 'fast', timeBudgetMs: 4000, sheetContour: r.contour, ...opts }) };
}

describe('nesting on a remnant: measured against its true outline', () => {
  it('L with a convex and a concave rounded corner, a bolt hole and a slot: margin, gap + kerf, rotation', () => {
    const d = drawing();
    const rest = d.pline(L);
    d.circle(150, 250, 20);
    d.pline(SLOT);
    const parts = [d.rect(700, 0, 160, 110), d.rect(900, 0, 120, 40), d.pline([[1100, 0], [1180, 0], [1100, 60]])];
    const { r, res } = nestOn(d.doc, rest.id, parts.map((p) => p.id), {
      spacing: 6, kerfAllowance: 2, sheetMargin: 10, allowedRotationsDeg: [0, 45, 90, 135, 180, 225, 270, 315],
      quantities: { [parts[0].id]: 3, [parts[1].id]: 6, [parts[2].id]: 6 },
    });
    expect(r.ok && r.holeCount).toBe(2);
    expect(res.placedCount + res.unplacedIds.length).toBe(15);
    expect(res.placedCount).toBeGreaterThanOrEqual(10);
    audit(res, trueRing(L), [circleRing(150, 250, 20), trueRing(SLOT)], 10, 8);
    // Nothing in the notch beyond the concave corner.
    for (const pl of res.placements) {
      expect(pl.previewOuter.some((p) => p.x > 345 && p.y > 255), `${pl.partLabel} in the notch`).toBe(false);
    }
    for (const id of res.unplacedIds) expect(res.unplacedReasons[id] ?? Object.values(res.unplacedReasons)[0]).toMatch(/remnant/i);
  });

  it('a round offcut with a centre hole: parts keep the margin from the arc and the hole, also turned', () => {
    const d = drawing();
    const disc = d.circle(0, 0, 200);
    d.circle(0, 0, 40);
    const part = d.rect(500, 0, 90, 50);
    const { res } = nestOn(d.doc, disc.id, [part.id], { spacing: 5, sheetMargin: 8, allowedRotationsDeg: [0, 30, 60, 90, 120, 150], quantities: { [part.id]: 30 } });
    expect(res.placedCount).toBeGreaterThan(4);
    expect(res.placedCount + res.unplacedIds.length).toBe(30);
    audit(res, circleRing(0, 0, 200), [circleRing(0, 0, 40)], 8, 5);
  });

  it('the same L in inches: margin, gap and kerf in inches', () => {
    const d = drawing('in');
    const s = 1 / 25.4;
    const rest = d.pline(L, s);
    d.circle(150 * s, 250 * s, 20 * s);
    const parts = [d.rect(30, 0, 6, 4), d.rect(40, 0, 4, 1.5)];
    const { res } = nestOn(d.doc, rest.id, parts.map((p) => p.id), {
      spacing: 0.2, kerfAllowance: 0.01, sheetMargin: 0.25, quantities: { [parts[0].id]: 3, [parts[1].id]: 6 },
    });
    expect(res.placedCount).toBeGreaterThanOrEqual(6);
    audit(res, trueRing(L, s), [circleRing(150 * s, 250 * s, 20 * s)], 0.25, 0.21);
  });

  it('two remnants in one drawing: the parts go on the one picked, never on the other, and it is no cut-out', () => {
    const d = drawing();
    const first = d.pline(L);
    const second = d.pline(L.map(([x, y, b]) => [x + 1000, y + 600, b] as V));
    const part = d.rect(2000, 0, 100, 60);
    const { r, res } = nestOn(d.doc, second.id, [part.id], { spacing: 5, sheetMargin: 5, quantities: { [part.id]: 8 } });
    expect(r.ok && r.holeCount).toBe(0);
    expect(res.placedCount).toBe(8);
    expect(res.sheets[0].originX).toBe(1000);
    expect(res.sheets[0].originY).toBe(600);
    audit(res, trueRing(L.map(([x, y, b]) => [x + 1000, y + 600, b] as V)), [], 5, 5);
    // In drawing coordinates every placed part lies on the second remnant, none on the first.
    const firstRing = trueRing(L);
    for (const pl of res.placements) {
      const world = pl.previewOuter.map((p) => ({ x: p.x + 1000, y: p.y + 600 }));
      expect(world.some((p) => pointInPolygon(p, firstRing))).toBe(false);
    }
    expect(first.id).not.toBe(second.id);
  });

  it('parts that cannot fit are counted with the reason, and the remnant never grows a second sheet', () => {
    const d = drawing();
    const rest = d.pline(L);
    const bar = d.rect(700, 0, 700, 80); // longer than the remnant's diagonal (632 mm)
    const small = d.rect(700, 200, 100, 100);
    const { res } = nestOn(d.doc, rest.id, [bar.id, small.id], { spacing: 5, sheetMargin: 5, quantities: { [bar.id]: 2, [small.id]: 40 } });
    expect(res.sheetsUsed).toBe(1);
    const bars = res.placements.filter((p) => p.partLabel.includes('700')).length;
    expect(bars).toBe(0);
    expect(res.placedCount + res.unplacedIds.length).toBe(42);
    expect(res.unplacedIds.length).toBeGreaterThanOrEqual(2);
    for (const reason of Object.values(res.unplacedReasons)) expect(reason).toMatch(/remnant/i);
    audit(res, trueRing(L), [], 5, 5);
  });
});
