import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CircleEntity,
  createBlankDocument,
  createId,
  makeBaseProps,
  PolylineEntity,
  RegionEntity,
  TextEntity,
} from '@core/index';
import { distPointToSegment, pointInPolygon, Point2D, pt } from '@geom/index';
import { nestParts2D, type NestResult } from './nestingEngine';
import { closeRemnantPolyline, pickRemnantFromSelection, resolveNestRemnant } from './nestRemnant';
import { cpuNow } from '../../test-support/cpuTime';

const IS_CI = Boolean((globalThis as { process?: { env?: { CI?: string } } }).process?.env?.CI);

function poly(doc: CadDocument, pts: Point2D[], closed = true): PolylineEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed, vertices: pts.map((p) => ({ ...p })) };
}
function rect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  return poly(doc, [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)]);
}
function circle(doc: CadDocument, cx: number, cy: number, r: number): CircleEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'circle', center: pt(cx, cy), radius: r };
}

function segDist(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): number {
  const o = (p: Point2D, q: Point2D, r: Point2D) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (o(a1, a2, b1) * o(a1, a2, b2) < 0 && o(b1, b2, a1) * o(b1, b2, a2) < 0) return 0;
  return Math.min(
    distPointToSegment(a1, b1, b2),
    distPointToSegment(a2, b1, b2),
    distPointToSegment(b1, a1, a2),
    distPointToSegment(b2, a1, a2),
  );
}
function ringDist(a: readonly Point2D[], b: readonly Point2D[]): number {
  let d = Infinity;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      d = Math.min(d, segDist(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length]));
    }
  }
  return d;
}

/** Independent geometric audit of a remnant result (does not reuse engine helpers). */
function auditRemnant(res: NestResult, margin: number, gap: number): void {
  expect(res.remnant).toBeDefined();
  const { outerLocal, holesLocal } = res.remnant!;
  expect(res.sheetsUsed).toBeLessThanOrEqual(1);
  for (const pl of res.placements) {
    const part = pl.previewOuter;
    for (const p of part) expect(pointInPolygon(p, outerLocal), `${pl.partLabel} vertex outside remnant`).toBe(true);
    expect(ringDist(part, outerLocal), `${pl.partLabel} too close to the remnant edge`).toBeGreaterThanOrEqual(margin - 1e-6);
    for (const h of holesLocal) {
      expect(pointInPolygon(part[0], h), `${pl.partLabel} placed inside a cut-out`).toBe(false);
      expect(pointInPolygon(h[0], part), `${pl.partLabel} covers a cut-out`).toBe(false);
      expect(ringDist(part, h), `${pl.partLabel} too close to a cut-out`).toBeGreaterThanOrEqual(margin - 1e-6);
    }
  }
  for (let i = 0; i < res.placements.length; i++) {
    for (let j = i + 1; j < res.placements.length; j++) {
      const a = res.placements[i];
      const b = res.placements[j];
      if (a.nestedInHole || b.nestedInHole) continue;
      expect(ringDist(a.previewOuter, b.previewOuter), `${a.partLabel} / ${b.partLabel} gap`).toBeGreaterThanOrEqual(gap - 1e-6);
    }
  }
}

function lRemnantDoc() {
  const doc = createBlankDocument('remnant', 'mm');
  // L-shaped remnant 800 × 600 with a 450 × 350 notch cut out of the top-right corner.
  const remnant = poly(doc, [pt(0, 0), pt(800, 0), pt(800, 250), pt(350, 250), pt(350, 600), pt(0, 600)]);
  const parts = [rect(doc, 1000, 0, 120, 80), rect(doc, 1200, 0, 60, 60), circle(doc, 1400, 50, 35)];
  doc.entities.push(remnant, ...parts);
  return { doc, remnant, parts };
}

describe('Remnant nesting — engine (sheetContour)', () => {
  it('nests inside a concave L-shaped remnant with margin, gap and kerf, never in the cut-away notch', () => {
    const { doc, remnant, parts } = lRemnantDoc();
    const r = resolveNestRemnant(doc, remnant.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const quantities = { [parts[0].id]: 8, [parts[1].id]: 10, [parts[2].id]: 6 };
    const res = nestParts2D(doc, parts.map((p) => p.id), {
      sheetWidth: 0,
      sheetHeight: 0,
      spacing: 6,
      kerfAllowance: 2,
      sheetMargin: 12,
      quantities,
      sheetContour: r.contour,
      timeBudgetMs: 4000,
    });
    expect(res.placedCount).toBe(24);
    auditRemnant(res, 12, 8);
    // Nothing sits in the notch (x > 350 and y > 250 is outside the L).
    for (const pl of res.placements) {
      const minX = Math.min(...pl.previewOuter.map((p) => p.x));
      const minY = Math.min(...pl.previewOuter.map((p) => p.y));
      expect(minX > 350 && minY > 250).toBe(false);
    }
    // Parts land on the remnant itself in the drawing (its bbox minimum is the sheet origin).
    expect(res.sheets[0].originX).toBe(0);
    expect(res.sheets[0].originY).toBe(0);
    expect(res.frameEntityIds).toEqual([]);
    // Utilization is measured against the remnant's own net area, not its bounding box.
    const net = 800 * 250 + 350 * 350;
    expect(res.remnant!.netArea).toBeCloseTo(net, 3);
    expect(res.utilizationPct).toBeCloseTo((res.sheets[0].usedArea / net) * 100, 1);
  });

  it('keeps every part clear of round and square cut-outs inside the remnant', () => {
    const doc = createBlankDocument('holes', 'mm');
    const remnant = rect(doc, 100, 100, 600, 400);
    const holeA = circle(doc, 300, 300, 90);
    const holeB = rect(doc, 480, 180, 120, 220);
    const part = rect(doc, 1000, 0, 70, 50);
    doc.entities.push(remnant, holeA, holeB, part);
    const r = resolveNestRemnant(doc, remnant.id);
    expect(r.ok && r.holeCount).toBe(2);
    if (!r.ok) return;
    expect(r.sourceEntityIds.sort()).toEqual([remnant.id, holeA.id, holeB.id].sort());
    const res = nestParts2D(doc, [part.id], {
      sheetWidth: 0,
      sheetHeight: 0,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [part.id]: 40 },
      sheetContour: r.contour,
    });
    expect(res.placedCount).toBeGreaterThan(20);
    auditRemnant(res, 10, 5);
    expect(res.sheets[0].originX).toBe(100);
    expect(res.placements.every((p) => p.x >= 100 && p.y >= 100)).toBe(true);
  });

  it('applies the edge margin as a true distance along a slanted edge', () => {
    const doc = createBlankDocument('slant', 'mm');
    // Trapezoid remnant with a 45° cut on the right side.
    const remnant = poly(doc, [pt(0, 0), pt(700, 0), pt(400, 300), pt(0, 300)]);
    const part = rect(doc, 900, 0, 60, 60);
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const res = nestParts2D(doc, [part.id], {
      sheetWidth: 0,
      sheetHeight: 0,
      spacing: 4,
      sheetMargin: 15,
      allowedRotationsDeg: [0],
      quantities: { [part.id]: 30 },
      sheetContour: r.contour,
    });
    expect(res.placedCount).toBeGreaterThan(15);
    auditRemnant(res, 15, 4);
    // The parts closest to the slanted edge sit right at the margin, not a full bounding box away.
    const slantD = Math.min(
      ...res.placements.map((pl) => ringDist(pl.previewOuter, [pt(700, 0), pt(400, 300)])),
    );
    expect(slantD).toBeGreaterThanOrEqual(15 - 1e-6);
    expect(slantD).toBeLessThan(40);
  });

  it('uses rotation to fit a long part into a tall narrow remnant', () => {
    const doc = createBlankDocument('rot', 'mm');
    const remnant = rect(doc, 0, 0, 120, 900);
    const part = rect(doc, 500, 0, 400, 60);
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const noRot = nestParts2D(doc, [part.id], {
      sheetWidth: 0, sheetHeight: 0, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0], sheetContour: r.contour,
    });
    expect(noRot.placedCount).toBe(0);
    expect(Object.values(noRot.unplacedReasons)[0]).toMatch(/remnant/i);
    const rot = nestParts2D(doc, [part.id], {
      sheetWidth: 0, sheetHeight: 0, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90],
      quantities: { [part.id]: 2 }, sheetContour: r.contour,
    });
    expect(rot.placedCount).toBe(2);
    expect(rot.placements.every((p) => p.rotationDeg === 90)).toBe(true);
    auditRemnant(rot, 5, 5);
  });

  it('never opens a second sheet: parts that do not fit are reported as unplaced with a reason', () => {
    const doc = createBlankDocument('full', 'mm');
    const remnant = rect(doc, 0, 0, 300, 200);
    const part = rect(doc, 500, 0, 90, 90);
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const res = nestParts2D(doc, [part.id], {
      sheetWidth: 0, sheetHeight: 0, spacing: 5, sheetMargin: 5, quantities: { [part.id]: 20 }, sheetContour: r.contour,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(6);
    expect(res.unplacedIds.length).toBe(14);
    expect(Object.values(res.unplacedReasons)[0]).toMatch(/space left on the remnant/);
    auditRemnant(res, 5, 5);
  });

  it('fill-sheet mode fills the remnant only', () => {
    const { doc, remnant, parts } = lRemnantDoc();
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const res = nestParts2D(doc, [parts[1].id], {
      sheetWidth: 0, sheetHeight: 0, spacing: 5, sheetMargin: 10, fillSheet: true, sheetContour: r.contour, timeBudgetMs: 3000,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBeGreaterThan(40);
    auditRemnant(res, 10, 5);
  });

  it('a rectangular sheet (no sheetContour) behaves exactly as before', () => {
    const { doc, parts } = lRemnantDoc();
    const res = nestParts2D(doc, parts.map((p) => p.id), { sheetWidth: 500, sheetHeight: 400, spacing: 5 });
    expect(res.remnant).toBeUndefined();
    expect(res.frameEntityIds.length).toBe(res.sheetsUsed);
    expect(res.sheets[0].width).toBe(500);
  });

  it(`performance: 40 mixed parts on a realistic irregular remnant with cut-outs`, () => {
    const doc = createBlankDocument('perf', 'mm');
    // Plasma remnant: irregular 1450 × 900 outline with a slanted cut, an L-notch and two round holes.
    const remnant = poly(doc, [
      pt(0, 0), pt(1300, 0), pt(1450, 220), pt(1450, 900), pt(900, 900), pt(900, 600), pt(520, 600), pt(380, 900), pt(0, 900),
    ]);
    const h1 = circle(doc, 300, 300, 110);
    const h2 = circle(doc, 1150, 650, 80);
    const shapes = [
      rect(doc, 2000, 0, 180, 120),
      rect(doc, 2300, 0, 90, 90),
      poly(doc, [pt(2500, 0), pt(2660, 0), pt(2660, 60), pt(2560, 60), pt(2560, 140), pt(2500, 140)]),
      circle(doc, 2800, 60, 55),
      poly(doc, [pt(3000, 0), pt(3150, 0), pt(3075, 110)]),
    ];
    doc.entities.push(remnant, h1, h2, ...shapes);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    expect(r.holeCount).toBe(2);
    const quantities = Object.fromEntries(shapes.map((s) => [s.id, 8]));
    const t0 = cpuNow();
    const res = nestParts2D(doc, shapes.map((s) => s.id), {
      sheetWidth: 0,
      sheetHeight: 0,
      spacing: 5,
      kerfAllowance: 1.5,
      sheetMargin: 10,
      quantities,
      quality: 'balanced',
      timeBudgetMs: 3000,
      sheetContour: r.contour,
    });
    const ms = cpuNow() - t0;
    console.log(
      `[remnant perf] 40 parts requested · ${res.placedCount} placed · ${res.utilizationPct}% of remnant · ${ms.toFixed(0)} ms (engine ${res.durationMs} ms, strategy ${res.strategyUsed}, timedOut ${res.timedOut})`,
    );
    expect(res.placedCount).toBe(40);
    auditRemnant(res, 10, 6.5);
    expect(ms).toBeLessThan(IS_CI ? 20000 : 6000);
  });
});

describe('Remnant nesting — picking and validating the outline', () => {
  it('explains an open polyline and closes it in one click', () => {
    const doc = createBlankDocument('open', 'mm');
    const open = poly(doc, [pt(0, 0), pt(500, 0), pt(500, 300), pt(0, 300)], false);
    doc.entities.push(open);
    const r = resolveNestRemnant(doc, open.id);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problem).toBe('open');
    expect(r.gap).toBeCloseTo(300, 6);
    expect(r.fix).toEqual({ kind: 'close-polyline', entityId: open.id });
    const fixed = closeRemnantPolyline(doc, open.id);
    const again = resolveNestRemnant(fixed, open.id);
    expect(again.ok).toBe(true);
  });

  it('chains loose lines into an outline, and reports a gap when the chain is open', () => {
    const doc = createBlankDocument('lines', 'mm');
    const line = (a: Point2D, b: Point2D) => ({ ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: a, p2: b });
    const ls = [line(pt(0, 0), pt(400, 0)), line(pt(400, 0), pt(400, 300)), line(pt(400, 300), pt(0, 300)), line(pt(0, 300), pt(0, 0))];
    doc.entities.push(...ls);
    const r = resolveNestRemnant(doc, ls[1].id);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sourceEntityIds.sort()).toEqual(ls.map((l) => l.id).sort());
    const broken = { ...doc, entities: doc.entities.slice(0, 3) };
    const b = resolveNestRemnant(broken, ls[0].id);
    expect(b.ok === false && b.problem).toBe('open');
    expect(b.ok === false && b.fix).toBeFalsy();
  });

  it('rejects a self-intersecting outline, text and tiny contours with a reason', () => {
    const doc = createBlankDocument('bad', 'mm');
    const bow = poly(doc, [pt(0, 0), pt(300, 300), pt(300, 0), pt(0, 300)]);
    const tiny = rect(doc, 1000, 0, 0.4, 0.4);
    const text: TextEntity = { ...makeBaseProps(doc), id: createId(), type: 'text', position: pt(0, 0), text: 'x', height: 5, rotation: 0, align: 'left' };
    doc.entities.push(bow, tiny, text);
    expect(resolveNestRemnant(doc, bow.id)).toMatchObject({ ok: false, problem: 'self-intersecting' });
    expect(resolveNestRemnant(doc, tiny.id)).toMatchObject({ ok: false, problem: 'too-small' });
    expect(resolveNestRemnant(doc, text.id)).toMatchObject({ ok: false, problem: 'not-contour' });
    expect(resolveNestRemnant(doc, 'missing')).toMatchObject({ ok: false, problem: 'not-found' });
  });

  it('accepts a region with an inner loop and a circle as remnants', () => {
    const doc = createBlankDocument('region', 'mm');
    const region: RegionEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'region',
      loops: [
        [pt(0, 0), pt(600, 0), pt(600, 400), pt(0, 400)],
        [pt(200, 100), pt(300, 100), pt(300, 200), pt(200, 200)],
      ],
    };
    const disc = circle(doc, 2000, 0, 300);
    doc.entities.push(region, disc);
    const r = resolveNestRemnant(doc, region.id);
    expect(r.ok && r.holeCount).toBe(1);
    if (r.ok) expect(r.netArea).toBeCloseTo(600 * 400 - 100 * 100, 6);
    const c = resolveNestRemnant(doc, disc.id);
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.contour.curvePad).toBeGreaterThan(0);
  });

  it('noun-first: the largest selected closed contour is the remnant, the rest stay parts', () => {
    const { doc, remnant, parts } = lRemnantDoc();
    expect(pickRemnantFromSelection(doc, [parts[0].id, remnant.id, parts[2].id])).toBe(remnant.id);
    expect(pickRemnantFromSelection(doc, [])).toBeNull();
  });

  it('a contour crossing the outline is not a cut-out (it can still be nested as a part)', () => {
    const doc = createBlankDocument('cross', 'mm');
    const remnant = rect(doc, 0, 0, 500, 500);
    const crossing = rect(doc, 450, 100, 100, 100);
    const inside = circle(doc, 200, 200, 40);
    doc.entities.push(remnant, crossing, inside);
    const r = resolveNestRemnant(doc, remnant.id);
    expect(r.ok && r.sourceEntityIds.sort()).toEqual([remnant.id, inside.id].sort());
  });
});
