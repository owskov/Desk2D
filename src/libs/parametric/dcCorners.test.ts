/**
 * The classic dimensional constraints (DCDISTANCE, DCHORIZ, DCVERT, DCRADIUS, DCDIAMETER, DCANGLE) keep corners
 * together like sketch dimensions do (dc-maal-hjoerner-01). Reproduces User Test R1 B1–B8 of skitsemaal-hjoerne-01,
 * driven through the commands with clicks and typed values as a user would:
 *  B1 angle on two loose lines turned the second line about its middle (corner gap 10,2); a new value did the same;
 *  B2 an angle between two edges of one polyline could not be picked;
 *  B3 a new radius on a fillet arc let go of both lines; B4 an impossible radius was reported as set and solved;
 *  B5 a length on a loose line / rectangle edge opened the outline; B6 a length on a polyline edge turned the polyline;
 *  B7 an angle on one corner of a rectangle of lines opened two corners; B8 a polyline fillet arc could not be picked.
 */
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type ParametricConstraint, type PolylineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import type { ActiveCommandState } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { polylineSegmentArc } from './associative';
import { cornersHold } from './sketchCorners';
import { solveConstraintsSafe } from './dofAnalyzer';
import * as sketch from './sketchDimension';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const A = (id: string, c: [number, number], r: number, s: number, e: number): CadEntity =>
  ({ ...base, id, type: 'arc', center: { x: c[0], y: c[1] }, radius: r, startAngle: s, endAngle: e }) as CadEntity;
const P = (id: string, pts: Array<[number, number, number?]>, closed = false): PolylineEntity =>
  ({ ...base, id, type: 'polyline', closed, vertices: pts.map(([x, y, b]) => (b ? { x, y, bulge: b } : { x, y })) }) as PolylineEntity;
const docWith = (...ents: CadEntity[]): CadDocument => {
  const doc = createBlankDocument();
  doc.entities = ents;
  return doc;
};
const get = <T extends CadEntity['type']>(doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as Extract<CadEntity, { type: T }>;
const near = (p: Point2D, q: Point2D, tol = 1e-5) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
const len = (p: Point2D, q: Point2D) => Math.hypot(q.x - p.x, q.y - p.y);
const lineLen = (doc: CadDocument, id: string) => {
  const l = get<'line'>(doc, id);
  return len(l.p1, l.p2);
};
/** Angle in degrees between the rays from `v` to `a` and from `v` to `b`. */
const inner = (v: Point2D, a: Point2D, b: Point2D) => {
  const u = { x: a.x - v.x, y: a.y - v.y };
  const w = { x: b.x - v.x, y: b.y - v.y };
  return (Math.acos((u.x * w.x + u.y * w.y) / (Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y))) * 180) / Math.PI;
};
const arcEnds = (doc: CadDocument, id: string) => {
  const a = get<'arc'>(doc, id);
  const at = (t: number) => ({ x: a.center.x + a.radius * Math.cos(t), y: a.center.y + a.radius * Math.sin(t) });
  return { start: at(a.startAngle), end: at(a.endAngle) };
};

interface Run {
  doc: CadDocument;
  logs: string[];
  state: ActiveCommandState | null;
  /** How many Undo steps the commands pushed. */
  undoSteps: number;
}

/** Start `cmd`, click `clicks` on the canvas, type `value` and Enter; apply the result like the app does. */
function run(doc: CadDocument, cmd: string, clicks: Point2D[], value: string, selected: string[] = []): Run {
  const logs: string[] = [];
  let undoSteps = 0;
  const started = startCommand(cmd, doc, new Set(selected));
  logs.push(...(started.logs ?? []));
  let state = started.nextState ?? null;
  for (const pt of clicks) {
    if (!state) break;
    const r = handleCommandPoint(state, pt, doc, 1);
    logs.push(...(r.logs ?? []));
    state = r.nextState ?? null;
  }
  if (!state) return { doc, logs, state, undoSteps };
  const r = handleCommandInput(state, value, doc, null, 1);
  logs.push(...(r.logs ?? []));
  let out = doc;
  if (r.docPatch) {
    out = r.docPatch(doc);
    if (r.pushUndo) undoSteps++;
  }
  return { doc: out, logs, state: r.nextState ?? null, undoSteps };
}

const corner = () => docWith(L('a', [0, 0], [50, 0]), L('b', [50, 0], [50, 40]));
const rect = () => docWith(L('bot', [0, 0], [60, 0]), L('right', [60, 0], [60, 40]), L('top', [60, 40], [0, 40]), L('left', [0, 40], [0, 0]));
const filleted = () => docWith(L('a', [0, 0], [40, 0]), A('f', [40, 10], 10, -Math.PI / 2, 0), L('b', [50, 10], [50, 40]));
const BULGE90 = Math.tan(Math.PI / 8);
const plineFillet = () => docWith(P('p', [[0, 0], [40, 0, BULGE90], [50, 10], [50, 40]]));
const ON_FILLET = { x: 40 + 10 * Math.cos(-Math.PI / 4), y: 10 + 10 * Math.sin(-Math.PI / 4) };

describe('DC constraints keep corners together (B1–B8)', () => {
  it('B1: DCANGLE on two loose lines that meet turns the second line about the corner and keeps its length', () => {
    const r = run(corner(), 'DCANGLE', [{ x: 25, y: 0 }, { x: 50, y: 20 }], '60');
    const a = get<'line'>(r.doc, 'a');
    const b = get<'line'>(r.doc, 'b');
    expect(r.undoSteps).toBe(1);
    expect(near(a.p1, { x: 0, y: 0 })).toBe(true);
    expect(near(a.p2, { x: 50, y: 0 })).toBe(true);
    expect(near(b.p1, a.p2)).toBe(true);
    expect(lineLen(r.doc, 'b')).toBeCloseTo(40, 5);
    expect(inner(a.p2, a.p1, b.p2)).toBeCloseTo(60, 4);
  });

  it('B1 (select first): the same corner holds when both lines are selected before DCANGLE', () => {
    const r = run(corner(), 'DCANGLE', [], '60', ['a', 'b']);
    const a = get<'line'>(r.doc, 'a');
    const b = get<'line'>(r.doc, 'b');
    expect(near(b.p1, a.p2)).toBe(true);
    expect(inner(a.p2, a.p1, b.p2)).toBeCloseTo(60, 4);
  });

  it('B1 (new value): changing the angle to 75 with the same plan keeps the corner', () => {
    const first = run(corner(), 'DCANGLE', [{ x: 25, y: 0 }, { x: 50, y: 20 }], '60');
    const rule = (first.doc.constraints ?? []).find((c) => c.kind === 'angle')!;
    const update = (sketch as unknown as Record<string, unknown>).updateRuleKeepingCorners as
      | ((doc: CadDocument, id: string, patch: Partial<ParametricConstraint>) => { ok: boolean; doc: CadDocument })
      | undefined;
    expect(typeof update).toBe('function');
    const res = update!(first.doc, rule.id, { expression: '75', targetValue: 75 });
    expect(res.ok).toBe(true);
    const a = get<'line'>(res.doc, 'a');
    const b = get<'line'>(res.doc, 'b');
    expect(near(b.p1, a.p2)).toBe(true);
    expect(lineLen(res.doc, 'b')).toBeCloseTo(40, 5);
    expect(inner(a.p2, a.p1, b.p2)).toBeCloseTo(75, 4);
  });

  it('B2: DCANGLE between two edges of one polyline can be picked and sets the corner angle', () => {
    const doc = docWith(P('p', [[0, 0], [50, 0], [50, 40]]));
    const r = run(doc, 'DCANGLE', [{ x: 25, y: 0 }, { x: 50, y: 20 }], '60');
    expect(r.logs.join('\n')).not.toMatch(/different second object/);
    expect(r.undoSteps).toBe(1);
    const p = get<'polyline'>(r.doc, 'p');
    expect(near(p.vertices[0], { x: 0, y: 0 })).toBe(true);
    expect(near(p.vertices[1], { x: 50, y: 0 })).toBe(true);
    expect(len(p.vertices[1], p.vertices[2])).toBeCloseTo(40, 5);
    expect(inner(p.vertices[1], p.vertices[0], p.vertices[2])).toBeCloseTo(60, 4);
  });

  it('B3: DCRADIUS on a fillet arc works like a new fillet: both lines stay on their lines and keep meeting the arc', () => {
    const r = run(filleted(), 'DCRADIUS', [ON_FILLET], '20');
    expect(r.undoSteps).toBe(1);
    const arc = get<'arc'>(r.doc, 'f');
    const ends = arcEnds(r.doc, 'f');
    const a = get<'line'>(r.doc, 'a');
    const b = get<'line'>(r.doc, 'b');
    expect(arc.radius).toBeCloseTo(20, 5);
    expect(near(a.p1, { x: 0, y: 0 })).toBe(true);
    expect(near(b.p2, { x: 50, y: 40 })).toBe(true);
    expect(near(a.p2, ends.start)).toBe(true);
    expect(near(b.p1, ends.end)).toBe(true);
    expect(near(a.p2, { x: 30, y: 0 })).toBe(true);
    expect(near(b.p1, { x: 50, y: 20 })).toBe(true);
  });

  it('B4: an impossible radius changes nothing and says why, instead of "set … and solved"', () => {
    const doc = filleted();
    const r = run(doc, 'DCRADIUS', [ON_FILLET], '100');
    expect(r.undoSteps).toBe(0);
    expect(r.doc).toBe(doc);
    const text = r.logs.join('\n');
    expect(text).not.toMatch(/and solved/);
    expect(text).toMatch(/no longer fits between its lines/);
  });

  it('B5: DCDISTANCE on a loose line moves the edge that meets it without turning it', () => {
    const r = run(corner(), 'DCDISTANCE', [{ x: 25, y: 0 }], '80');
    const a = get<'line'>(r.doc, 'a');
    const b = get<'line'>(r.doc, 'b');
    expect(lineLen(r.doc, 'a')).toBeCloseTo(80, 5);
    expect(near(a.p2, b.p1)).toBe(true);
    expect(near(b.p1, { x: 80, y: 0 })).toBe(true);
    expect(near(b.p2, { x: 80, y: 40 })).toBe(true);
  });

  it('B5 (rectangle): DCDISTANCE on one edge keeps the outline closed and says that another edge changed', () => {
    const before = rect();
    const r = run(before, 'DCDISTANCE', [{ x: 30, y: 0 }], '80');
    expect(lineLen(r.doc, 'bot')).toBeCloseTo(80, 5);
    expect(cornersHold(before, r.doc)).toBe(true);
    expect(get<'line'>(r.doc, 'right').p1.x).toBeCloseTo(get<'line'>(r.doc, 'right').p2.x, 5);
    expect(lineLen(r.doc, 'right')).toBeCloseTo(40, 5);
    expect(r.logs.join('\n')).toMatch(/edges you did not dimension changed length/);
  });

  it('B6: DCDISTANCE on a polyline edge keeps both edges in their direction', () => {
    const doc = docWith(P('p', [[0, 0], [50, 0], [50, 40]]));
    const r = run(doc, 'DCDISTANCE', [{ x: 25, y: 0 }], '80');
    const p = get<'polyline'>(r.doc, 'p');
    expect(near(p.vertices[0], { x: 0, y: 0 })).toBe(true);
    expect(near(p.vertices[1], { x: 80, y: 0 })).toBe(true);
    expect(near(p.vertices[2], { x: 80, y: 40 })).toBe(true);
  });

  it('B7: DCANGLE on one corner of a rectangle of four lines keeps the outline closed', () => {
    const before = rect();
    const r = run(before, 'DCANGLE', [{ x: 30, y: 0 }, { x: 60, y: 20 }], '80');
    expect(r.undoSteps).toBe(1);
    expect(cornersHold(before, r.doc)).toBe(true);
    const bot = get<'line'>(r.doc, 'bot');
    const right = get<'line'>(r.doc, 'right');
    expect(inner(bot.p2, bot.p1, right.p2)).toBeCloseTo(80, 4);
  });

  it('B8: DCRADIUS on a polyline fillet arc can be picked and keeps the straight edges on their lines', () => {
    const r = run(plineFillet(), 'DCRADIUS', [ON_FILLET], '20');
    expect(r.logs.join('\n')).not.toMatch(/click a circle or arc/);
    expect(r.undoSteps).toBe(1);
    const p = get<'polyline'>(r.doc, 'p');
    expect(polylineSegmentArc(p, 1)!.radius).toBeCloseTo(20, 5);
    expect(near(p.vertices[0], { x: 0, y: 0 })).toBe(true);
    expect(near(p.vertices[1], { x: 30, y: 0 })).toBe(true);
    expect(near(p.vertices[2], { x: 50, y: 20 })).toBe(true);
    expect(near(p.vertices[3], { x: 50, y: 40 })).toBe(true);
  });

  it('B8 (diameter): DCDIAMETER on a polyline fillet arc works the same', () => {
    const r = run(plineFillet(), 'DCDIAMETER', [ON_FILLET], '40');
    const p = get<'polyline'>(r.doc, 'p');
    expect(polylineSegmentArc(p, 1)!.radius).toBeCloseTo(20, 5);
    expect(near(p.vertices[1], { x: 30, y: 0 })).toBe(true);
  });

  it('B8 (too big): an impossible radius on a polyline fillet changes nothing and says why', () => {
    const doc = plineFillet();
    const r = run(doc, 'DCRADIUS', [ON_FILLET], '100');
    expect(r.doc).toBe(doc);
    expect(r.logs.join('\n')).toMatch(/no longer fits between its lines/);
  });

  it('B8 (straight segment): clicking a straight polyline segment for a radius says to click its curved segment', () => {
    const doc = plineFillet();
    const started = startCommand('DCRADIUS', doc, new Set()).nextState!;
    const r = handleCommandPoint(started, { x: 20, y: 0 }, doc, 1);
    expect((r.logs ?? []).join('\n')).toMatch(/curved segment/);
    expect(r.nextState?.mode).not.toBe('VALUE');
  });

  it('a value nobody can meet without opening a corner changes nothing and says why', () => {
    // The fixed far line makes the corner impossible to keep at 30°: the second line would have to leave it.
    const doc = corner();
    doc.entities.push(L('c', [50, 40], [90, 40]), L('d', [90, 40], [90, 0]), L('e', [90, 0], [50, 0]));
    doc.constraints = [
      { id: 'fx', category: 'geometric', kind: 'fix', entityIds: ['c'] },
      { id: 'fy', category: 'geometric', kind: 'fix', entityIds: ['a'] },
    ];
    const r = run(doc, 'DCANGLE', [{ x: 25, y: 0 }, { x: 50, y: 20 }], '30');
    expect(r.undoSteps).toBe(0);
    expect(r.doc).toBe(doc);
    const text = r.logs.join('\n');
    expect(text).not.toMatch(/and solved/);
    expect(text).toMatch(/^DCANGLE: \S/m);
  });

  it('a solved drawing saves, reopens unchanged and does not move, also when every rule is solved again', () => {
    const r = run(corner(), 'DCANGLE', [{ x: 25, y: 0 }, { x: 50, y: 20 }], '60');
    const reopened = deserializeProject(serializeProject(r.doc));
    const again = solveConstraintsSafe(reopened);
    expect(again.rolledBack).toBe(false);
    for (const id of ['a', 'b']) {
      const was = get<'line'>(r.doc, id);
      for (const d of [reopened, again.doc]) {
        const is = get<'line'>(d, id);
        expect(near(was.p1, is.p1, 1e-6) && near(was.p2, is.p2, 1e-6)).toBe(true);
      }
    }
    // The ends that met are joined by ordinary Join points rules, which stay in the drawing.
    expect((r.doc.constraints ?? []).some((c) => c.kind === 'coincident')).toBe(true);
  });
});

describe('a new value on a DC rule (badge edit, Parameters, variables) uses the same corner plan', () => {
  it('a variable that drives a length moves the edge that meets it without turning it', () => {
    const doc = corner();
    doc.parameters = [{ name: 'W', expression: '50', value: 50 }];
    const placed = run(doc, 'DCDISTANCE', [{ x: 25, y: 0 }], 'W');
    const rule = (placed.doc.constraints ?? []).find((c) => c.kind === 'distance')!;
    const withW: CadDocument = { ...placed.doc, parameters: [{ name: 'W', expression: '90', value: 90 }] };
    const res = sketch.updateRuleKeepingCorners(withW, rule.id, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(lineLen(res.doc, 'a')).toBeCloseTo(90, 5);
    expect(near(get<'line'>(res.doc, 'b').p1, { x: 90, y: 0 })).toBe(true);
    expect(near(get<'line'>(res.doc, 'b').p2, { x: 90, y: 40 })).toBe(true);
  });

  it('a new radius that does not fit changes nothing and says why', () => {
    const placed = run(filleted(), 'DCRADIUS', [ON_FILLET], '15');
    const rule = (placed.doc.constraints ?? []).find((c) => c.kind === 'radius')!;
    const res = sketch.updateRuleKeepingCorners(placed.doc, rule.id, { expression: '100', targetValue: 100 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('tooBig');
    expect(res.message).toMatch(/no longer fits between its lines/);
    expect(res.message).not.toMatch(/driven/);
  });
});
