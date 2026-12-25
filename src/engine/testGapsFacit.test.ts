import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import type { ArcEntity, CircleEntity, EllipseEntity, LineEntity, PolylineEntity } from '@core/types';
import { applyEntityGripMove, joinEntities } from '@core/entityOps';
import { breakEntityAtPoints, extendEntityAtPoint, filletTwoLines, offsetEntity, trimEntityAtPoint } from '@core/modifyOps';
import { handleCommandInput, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// gns-testhuller-01: everyday drawing and editing checked against a list of expected results written before the
// code was read (see the team report). Each block covers a path no other test ran, or pins a result to its value.

const style = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const line = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity =>
  ({ ...style, id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as LineEntity;
const arc = (id: string, cx: number, cy: number, r: number, a0: number, a1: number): ArcEntity =>
  ({ ...style, id, type: 'arc', center: { x: cx, y: cy }, radius: r, startAngle: a0, endAngle: a1, clockwise: false }) as ArcEntity;
const circle = (id: string, cx: number, cy: number, r: number): CircleEntity =>
  ({ ...style, id, type: 'circle', center: { x: cx, y: cy }, radius: r }) as CircleEntity;
const docWith = (...entities: CadEntity[]): CadDocument => ({ ...createBlankDocument(), entities });
const deg = (d: number) => (d * Math.PI) / 180;
const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const expectPoint = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 9);
  expect(p.y).toBeCloseTo(y, 9);
};
const sweepCcw = (a: ArcEntity) => norm(a.endAngle - a.startAngle) || 2 * Math.PI;

/** Run a command with typed input ('' = Enter) on a document, with a preselection (noun-first). */
function run(cmd: string, inputs: string[], doc: CadDocument = createBlankDocument(), selected: string[] = []) {
  const start = startCommand(cmd, doc, new Set(selected));
  if (start.docPatch) doc = start.docPatch(doc);
  let state: ActiveCommandState | null = start.nextState ?? null;
  const logs: string[] = [...(start.logs ?? [])];
  let last: CommandActionResult | undefined;
  for (const input of inputs) {
    if (!state) throw new Error(`${cmd} ended before "${input}"`);
    last = handleCommandInput(state, input, doc, null, 0);
    if (last.docPatch) doc = last.docPatch(doc);
    logs.push(...(last.logs ?? []));
    state = last.nextState ?? null;
  }
  return { doc, logs, state };
}

describe('F1 LINE: typed points and Close', () => {
  it('(0,0) → (100,0) → (100,50), Close: three lines of 100, 50 and 111.803399', () => {
    const { doc } = run('LINE', ['0,0', '100,0', '100,50', 'C']);
    const lines = doc.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(lines.map((l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y))).toEqual([
      expect.closeTo(100, 9),
      expect.closeTo(50, 9),
      expect.closeTo(Math.hypot(100, 50), 9),
    ]);
    expectPoint(lines[2].p2, 0, 0);
  });
});

describe('F2 CIRCLE: centre/radius, 2P and 3P', () => {
  const only = (doc: CadDocument) => doc.entities.find((e): e is CircleEntity => e.type === 'circle')!;
  it('centre (10,20), radius 5', () => {
    const c = only(run('CIRCLE', ['10,20', '5']).doc);
    expectPoint(c.center, 10, 20);
    expect(c.radius).toBeCloseTo(5, 9);
    expect(Math.PI * c.radius ** 2).toBeCloseTo(78.539816, 6);
  });
  it('2P (0,0),(10,0): centre (5,0), radius 5', () => {
    const c = only(run('CIRCLE', ['2P', '0,0', '10,0']).doc);
    expectPoint(c.center, 5, 0);
    expect(c.radius).toBeCloseTo(5, 9);
  });
  it('3P (0,0),(10,0),(0,10): centre (5,5), radius 7.071068', () => {
    const c = only(run('CIRCLE', ['3P', '0,0', '10,0', '0,10']).doc);
    expectPoint(c.center, 5, 5);
    expect(c.radius).toBeCloseTo(Math.SQRT2 * 5, 9);
  });
});

describe('F3 RECTANG: plain and with rounded corners', () => {
  const shoelace = (v: { x: number; y: number }[]) => Math.abs(v.reduce((a, p, i) => a + p.x * v[(i + 1) % v.length].y - v[(i + 1) % v.length].x * p.y, 0)) / 2;
  it('(0,0)–(30,20): a closed polyline with 4 corners, area 600', () => {
    const pl = run('RECTANG', ['0,0', '30,20']).doc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(pl.closed).toBe(true);
    expect(pl.vertices).toHaveLength(4);
    expect(shoelace(pl.vertices)).toBeCloseTo(600, 9);
  });
  it('with fillet 5: four quarter-circle bulges (tan 22.5° = 0.414214), straight parts 20 and 10', () => {
    const pl = run('RECTANG', ['F', '5', '0,0', '30,20']).doc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(pl.closed).toBe(true);
    const bulges = pl.vertices.map((v) => Math.abs(v.bulge ?? 0)).filter((b) => b > 1e-9);
    expect(bulges).toHaveLength(4);
    for (const b of bulges) expect(b).toBeCloseTo(Math.tan(Math.PI / 8), 6);
    // Polygon area of the straight-chord shape + 4 circular segments = 600 − (4 − π)·25 = 578.539816.
    const chordArea = shoelace(pl.vertices);
    const segment = (25 / 2) * (Math.PI / 2 - 1);
    expect(chordArea + 4 * segment).toBeCloseTo(600 - (4 - Math.PI) * 25, 6);
  });
});

describe('F4 MOVE: base point (0,0) to (12.5,−7)', () => {
  it('moves a line by exactly the displacement and keeps a circle and an arc unchanged in shape', () => {
    const doc = docWith(line('l', 0, 0, 10, 0), circle('c', 5, 5, 3), arc('a', 0, 0, 4, deg(30), deg(120)));
    const out = run('MOVE', ['0,0', '12.5,-7'], doc, ['l', 'c', 'a']).doc;
    const l = out.entities.find((e) => e.id === 'l') as LineEntity;
    expectPoint(l.p1, 12.5, -7);
    expectPoint(l.p2, 22.5, -7);
    const c = out.entities.find((e) => e.id === 'c') as CircleEntity;
    expectPoint(c.center, 17.5, -2);
    expect(c.radius).toBe(3);
    const a = out.entities.find((e) => e.id === 'a') as ArcEntity;
    expectPoint(a.center, 12.5, -7);
    expect(a.startAngle).toBeCloseTo(deg(30), 12);
    expect(a.endAngle).toBeCloseTo(deg(120), 12);
  });
});

describe('F5 TRIM', () => {
  it('a line cut by x=40, picked at x=70, keeps (0,0)–(40,0)', () => {
    const target = line('t', 0, 0, 100, 0);
    const doc = docWith(target, line('k', 40, -10, 40, 10));
    const res = trimEntityAtPoint(doc, target, { x: 70, y: 0 })!;
    expect(res.removeIds).toEqual(['t']);
    expect(res.addEntities).toHaveLength(1);
    const kept = res.addEntities[0] as LineEntity;
    expectPoint(kept.p1, 0, 0);
    expectPoint(kept.p2, 40, 0);
  });
  it('two cutters x=40 and x=60, picked at 50: two lines (0,0)–(40,0) and (60,0)–(100,0)', () => {
    const target = line('t', 0, 0, 100, 0);
    const doc = docWith(target, line('k1', 40, -10, 40, 10), line('k2', 60, -10, 60, 10));
    const res = trimEntityAtPoint(doc, target, { x: 50, y: 0 })!;
    const kept = (res.addEntities as LineEntity[]).map((l) => [l.p1.x, l.p2.x].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
    expect(kept).toEqual([
      [expect.closeTo(0, 9), expect.closeTo(40, 9)],
      [expect.closeTo(60, 9), expect.closeTo(100, 9)],
    ]);
  });
  it('a circle r10 cut by y=0, picked at the top, keeps the lower half arc (length 31.415927)', () => {
    const target = circle('c', 0, 0, 10);
    const doc = docWith(target, line('k', -20, 0, 20, 0));
    const res = trimEntityAtPoint(doc, target, { x: 0, y: 10 })!;
    expect(res.addEntities).toHaveLength(1);
    const a = res.addEntities[0] as ArcEntity;
    expect(a.type).toBe('arc');
    expect(a.radius).toBeCloseTo(10, 9);
    expect(sweepCcw(a) * a.radius).toBeCloseTo(Math.PI * 10, 6);
    // The remaining half is below the cutter: its middle is at (0,−10).
    const mid = (a.clockwise ? a.startAngle - sweepCcw(a) / 2 : a.startAngle + sweepCcw(a) / 2);
    expect(10 * Math.sin(mid)).toBeCloseTo(-10, 6);
  });
});

describe('F6 JOIN', () => {
  it('(0,0)–(10,0) and (10,0)–(10,5) become one polyline with 3 vertices, length 15', () => {
    const res = joinEntities([line('a', 0, 0, 10, 0), line('b', 10, 0, 10, 5)]);
    expect(res.joined).toHaveLength(1);
    const v = res.joined[0].vertices;
    expect(v).toHaveLength(3);
    const len = v.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - v[i].x, p.y - v[i].y), 0);
    expect(len).toBeCloseTo(15, 9);
    expect([...res.consumedIds].sort()).toEqual(['a', 'b']);
  });
  it('the JOIN command joins two touching arcs of one circle into one polyline over both spans', () => {
    // The facit said "one arc" (the other program's JOIN keeps arcs as an arc). Desk2D documents JOIN as making one
    // polyline; the shape must still be exactly the two quarter arcs.
    const doc = docWith(arc('a1', 0, 0, 10, 0, deg(90)), arc('a2', 0, 0, 10, deg(90), deg(180)));
    const { doc: out } = run('JOIN', [], doc, ['a1', 'a2']);
    expect(out.entities).toHaveLength(1);
    const pl = out.entities[0] as PolylineEntity;
    expect(pl.type).toBe('polyline');
    expect(pl.closed).toBe(false);
    const v = pl.vertices;
    expect(v).toHaveLength(3);
    expectPoint(v[0], 10, 0);
    expectPoint(v[1], 0, 10);
    expectPoint(v[2], -10, 0);
    expect(v[0].bulge).toBeCloseTo(Math.tan(Math.PI / 8), 12);
    expect(v[1].bulge).toBeCloseTo(Math.tan(Math.PI / 8), 12);
  });
});

describe('F7 OFFSET of a line, a circle and an arc', () => {
  it('line (0,0)–(100,0), 5 towards +y: (0,5)–(100,5)', () => {
    const o = offsetEntity(line('l', 0, 0, 100, 0), 5, { x: 50, y: 20 }) as LineEntity;
    expectPoint(o.p1, 0, 5);
    expectPoint(o.p2, 100, 5);
  });
  it('circle r10 by 3: outwards r13, inwards r7, inwards by 10 gives nothing', () => {
    const c = circle('c', 0, 0, 10);
    expect((offsetEntity(c, 3, { x: 30, y: 0 }) as CircleEntity).radius).toBeCloseTo(13, 9);
    expect((offsetEntity(c, 3, { x: 1, y: 0 }) as CircleEntity).radius).toBeCloseTo(7, 9);
    expect(offsetEntity(c, 10, { x: 1, y: 0 })).toBeNull();
  });
  it('arc r10 from 0° to 90° by 3: outwards r13, inwards r7, same centre and angles; inwards by 10 gives nothing', () => {
    const a = arc('a', 2, 3, 10, 0, deg(90));
    const out = offsetEntity(a, 3, { x: 2 + 20, y: 3 + 20 }) as ArcEntity;
    const inn = offsetEntity(a, 3, { x: 2 + 1, y: 3 + 1 }) as ArcEntity;
    for (const [o, r] of [[out, 13], [inn, 7]] as const) {
      expect(o.type).toBe('arc');
      expect(o.radius).toBeCloseTo(r, 9);
      expectPoint(o.center, 2, 3);
      expect(o.startAngle).toBeCloseTo(0, 12);
      expect(o.endAngle).toBeCloseTo(deg(90), 12);
      expect(o.id).not.toBe('a');
    }
    expect(a.radius).toBe(10);
    expect(offsetEntity(a, 10, { x: 2 + 1, y: 3 + 1 })).toBeNull();
  });
});

describe('F8 FILLET of two lines', () => {
  it('R10 on (0,0)–(100,0) and (0,0)–(0,100): lines start at 10, arc centre (10,10), length 15.707963', () => {
    const res = filletTwoLines(line('a', 0, 0, 100, 0), line('b', 0, 0, 0, 100), 10, { x: 50, y: 0 }, { x: 0, y: 50 })!;
    const ends = (l: LineEntity) => [l.p1, l.p2].sort((p, q) => p.x + p.y - (q.x + q.y));
    expectPoint(ends(res.updated1)[0], 10, 0);
    expectPoint(ends(res.updated1)[1], 100, 0);
    expectPoint(ends(res.updated2)[0], 0, 10);
    expectPoint(ends(res.updated2)[1], 0, 100);
    expect(res.arc).not.toBeNull();
    expectPoint(res.arc!.center, 10, 10);
    expect(res.arc!.radius).toBeCloseTo(10, 9);
    expect(sweepCcw(res.arc!) * 10).toBeCloseTo(Math.PI * 5, 6);
  });
  it('R0 on (5,0)–(100,0) and (0,5)–(0,100) extends both to the corner (0,0) with no arc', () => {
    const res = filletTwoLines(line('a', 5, 0, 100, 0), line('b', 0, 5, 0, 100), 0, { x: 50, y: 0 }, { x: 0, y: 50 })!;
    const near0 = (l: LineEntity) => (Math.hypot(l.p1.x, l.p1.y) < Math.hypot(l.p2.x, l.p2.y) ? l.p1 : l.p2);
    expectPoint(near0(res.updated1), 0, 0);
    expectPoint(near0(res.updated2), 0, 0);
    expect(res.arc).toBeNull();
  });
});

describe('EXTEND to a boundary', () => {
  it('a line (0,0)–(30,0) picked near its right end extends to the boundary x=50', () => {
    const target = line('t', 0, 0, 30, 0);
    const doc = docWith(target, line('b', 50, -10, 50, 10));
    const out = extendEntityAtPoint(doc, target, { x: 28, y: 0 }) as LineEntity;
    expectPoint(out.p1, 0, 0);
    expectPoint(out.p2, 50, 0);
  });
  it('picked near its left end it extends that end to the boundary x=−20 and keeps the right end', () => {
    const target = line('t', 0, 0, 30, 0);
    const doc = docWith(target, line('b', -20, -10, -20, 10));
    const out = extendEntityAtPoint(doc, target, { x: 2, y: 0 }) as LineEntity;
    expectPoint(out.p1, -20, 0);
    expectPoint(out.p2, 30, 0);
  });
  it('an arc r10 from 0° to 90° picked near its end extends to the line x=−5 (end at 120°)', () => {
    const target = arc('t', 0, 0, 10, 0, deg(90));
    const doc = docWith(target, line('b', -5, 0, -5, 20));
    const out = extendEntityAtPoint(doc, target, { x: 0.5, y: 10 }) as ArcEntity;
    expect(out.type).toBe('arc');
    expect(out.radius).toBeCloseTo(10, 9);
    expect(norm(out.startAngle)).toBeCloseTo(0, 9);
    expect(norm(out.endAngle)).toBeCloseTo(deg(120), 9);
  });
});

describe('BREAK of a circle and an arc between two points', () => {
  it('a circle r10 broken from 0° to 90° keeps the 270° arc from 90° to 0°', () => {
    const parts = breakEntityAtPoints(circle('c', 0, 0, 10), { x: 10, y: 0 }, { x: 0, y: 10 })!;
    expect(parts).toHaveLength(1);
    const a = parts[0] as ArcEntity;
    expect(a.type).toBe('arc');
    expect(a.radius).toBeCloseTo(10, 9);
    expect(norm(a.startAngle)).toBeCloseTo(deg(90), 9);
    expect(norm(a.endAngle)).toBeCloseTo(0, 9);
    expect(sweepCcw(a)).toBeCloseTo(deg(270), 9);
  });
  it('an arc from 0° to 180° broken between 60° and 120° leaves 0°–60° and 120°–180°', () => {
    const at = (d: number) => ({ x: 10 * Math.cos(deg(d)), y: 10 * Math.sin(deg(d)) });
    const parts = breakEntityAtPoints(arc('a', 0, 0, 10, 0, deg(180)), at(60), at(120))!;
    const spans = (parts as ArcEntity[]).map((p) => [norm(p.startAngle), norm(p.endAngle)]).sort((x, y) => x[0] - y[0]);
    expect(spans).toEqual([
      [expect.closeTo(0, 9), expect.closeTo(deg(60), 9)],
      [expect.closeTo(deg(120), 9), expect.closeTo(deg(180), 9)],
    ]);
  });
});

describe('grip edits', () => {
  it('a line midpoint grip moves the whole line and keeps its length', () => {
    const l = applyEntityGripMove(line('l', 0, 0, 10, 0), 'mid', { x: 5, y: 7 }) as LineEntity;
    expectPoint(l.p1, 0, 7);
    expectPoint(l.p2, 10, 7);
  });
  it('arc grips: start and end change only that angle, mid changes only the radius, centre moves only the centre', () => {
    const a = arc('a', 0, 0, 10, 0, deg(90));
    const s = applyEntityGripMove(a, 'start', { x: 0, y: -10 }) as ArcEntity;
    expect(norm(s.startAngle)).toBeCloseTo(deg(270), 9);
    expect(s.endAngle).toBeCloseTo(deg(90), 12);
    expect(s.radius).toBe(10);
    const e = applyEntityGripMove(a, 'end', { x: -10, y: 0 }) as ArcEntity;
    expect(e.startAngle).toBe(0);
    expect(norm(e.endAngle)).toBeCloseTo(deg(180), 9);
    const m = applyEntityGripMove(a, 'mid', { x: 15 * Math.SQRT1_2, y: 15 * Math.SQRT1_2 }) as ArcEntity;
    expect(m.radius).toBeCloseTo(15, 9);
    expect([m.startAngle, m.endAngle]).toEqual([0, deg(90)]);
    const c = applyEntityGripMove(a, 'center', { x: 3, y: 4 }) as ArcEntity;
    expectPoint(c.center, 3, 4);
    expect([c.radius, c.startAngle, c.endAngle]).toEqual([10, 0, deg(90)]);
    expect(a.startAngle).toBe(0); // the source arc is never changed
  });
  it('ellipse grips: rx sets the major radius and the rotation, ry only the minor radius', () => {
    const el = { ...style, id: 'e', type: 'ellipse', center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0, startAngle: 0, endAngle: 2 * Math.PI } as EllipseEntity;
    const rx = applyEntityGripMove(el, 'rx', { x: 0, y: 25 }) as EllipseEntity;
    expect(rx.rx).toBeCloseTo(25, 9);
    expect(rx.rotation).toBeCloseTo(deg(90), 9);
    expect(rx.ry).toBe(10);
    const ry = applyEntityGripMove(el, 'ry', { x: 0, y: 12 }) as EllipseEntity;
    expect(ry.ry).toBeCloseTo(12, 9);
    expect([ry.rx, ry.rotation]).toEqual([20, 0]);
  });
});

describe('SCALE with Copy', () => {
  it('keeps the original and adds a copy scaled by 2 about the base point', () => {
    const doc = docWith(line('l', 10, 0, 20, 0));
    const out = run('SCALE', ['0,0', 'C', '2'], doc, ['l']).doc;
    const lines = out.entities.filter((e): e is LineEntity => e.type === 'line');
    expect(lines).toHaveLength(2);
    const orig = lines.find((l) => l.id === 'l')!;
    expectPoint(orig.p1, 10, 0);
    expectPoint(orig.p2, 20, 0);
    const copy = lines.find((l) => l.id !== 'l')!;
    expectPoint(copy.p1, 20, 0);
    expectPoint(copy.p2, 40, 0);
  });
});
