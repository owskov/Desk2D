/**
 * SKETCHDIM (Preview) keeps corners together: an angle, radius or length sketch dimension on lines, arcs and polylines
 * whose ends meet must leave those ends meeting, must not stretch edges nobody dimensioned, must change nothing and say
 * why when the value cannot be met, and stays one Undo step that saves and reopens the same.
 * Reproduces finde-fejl-20261224-1445 K1 (corner opened by 10,35; fillet arc let go of its lines by 10; polyline edges
 * 50 → 60,2 and 40 → 50,7).
 */
import { describe, expect, it } from 'vitest';
import { bulgeToArc, type Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type PolylineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '../export/projectIO';
import {
  applySketchTarget,
  measureSketchTarget,
  refreshSketchTarget,
  sketchAngleSigns,
  sketchEdgeOf,
  sketchRoundOf,
  trySketchDimensionValue,
  type SketchEdge,
  type SketchRound,
  type SketchTarget,
} from './sketchDimension';
import { cornersHold } from './sketchCorners';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number], extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base, ...extra, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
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
const edgeOf = (doc: CadDocument, id: string, near: Point2D) => sketchEdgeOf(doc.entities.find((e) => e.id === id)!, near) as SketchEdge;
const near = (p: Point2D, q: Point2D, tol = 1e-6) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
const lineLen = (doc: CadDocument, id: string) => {
  const l = get<'line'>(doc, id);
  return Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
};
const segLen = (pl: PolylineEntity, k: number) => {
  const p = pl.vertices[k];
  const q = pl.vertices[(k + 1) % pl.vertices.length];
  return Math.hypot(q.x - p.x, q.y - p.y);
};
const arcEnds = (doc: CadDocument, id: string) => {
  const a = get<'arc'>(doc, id);
  const at = (t: number) => ({ x: a.center.x + a.radius * Math.cos(t), y: a.center.y + a.radius * Math.sin(t) });
  return { start: at(a.startAngle), end: at(a.endAngle) };
};

/** The drawing from the report: LINE 0,0 → 50,0 → 50,40 as two loose lines. */
const corner = () => docWith(L('a', [0, 0], [50, 0]), L('b', [50, 0], [50, 40]));
const angleTarget = (doc: CadDocument, a: string, aAt: Point2D, b: string, bAt: Point2D, inside: Point2D): SketchTarget => {
  const ea = edgeOf(doc, a, aAt);
  const eb = edgeOf(doc, b, bAt);
  return { type: 'angle', a: ea, b: eb, signs: sketchAngleSigns(ea, eb, inside)! };
};
/** FILLET R10 of that corner: the lines end where the arc begins and ends. */
const filleted = () => docWith(L('a', [0, 0], [40, 0]), A('f', [40, 10], 10, -Math.PI / 2, 0), L('b', [50, 10], [50, 40]));

describe('SKETCHDIM keeps corners together', () => {
  it('an angle on two lines that meet turns the second line about the corner and keeps its length', () => {
    const doc = corner();
    const t = angleTarget(doc, 'a', { x: 25, y: 0 }, 'b', { x: 50, y: 20 }, { x: 45, y: 5 });
    const res = applySketchTarget(doc, t, { x: 45, y: 5 }, '60', { dimId: 'da' });
    expect(res.status).toBe('driving');
    expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(60, 5);
    const a = get<'line'>(res.doc, 'a');
    const b = get<'line'>(res.doc, 'b');
    // The corner stays closed (it opened by 10,35 before) and the reference line stays where it was.
    expect(near(a.p2, b.p1)).toBe(true);
    expect(near(a.p1, { x: 0, y: 0 })).toBe(true);
    expect(near(a.p2, { x: 50, y: 0 })).toBe(true);
    expect(lineLen(res.doc, 'b')).toBeCloseTo(40, 6);
    // The ends are joined by an ordinary Join points rule, so later edits keep the corner too.
    expect(res.doc.constraints?.filter((c) => c.kind === 'coincident')).toHaveLength(1);
    expect(cornersHold(doc, res.doc)).toBe(true);
  });

  it('an angle on a polyline corner keeps both edge lengths (50 and 40, not 60,2 and 50,7)', () => {
    const doc = docWith(P('pl', [[0, 0], [50, 0], [50, 40]]));
    const t = angleTarget(doc, 'pl', { x: 25, y: 0 }, 'pl', { x: 50, y: 20 }, { x: 45, y: 5 });
    const res = applySketchTarget(doc, t, { x: 45, y: 5 }, '60', { dimId: 'da' });
    expect(res.status).toBe('driving');
    expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(60, 5);
    const pl = get<'polyline'>(res.doc, 'pl');
    expect(segLen(pl, 0)).toBeCloseTo(50, 6);
    expect(segLen(pl, 1)).toBeCloseTo(40, 6);
    expect(near(pl.vertices[0], { x: 0, y: 0 })).toBe(true);
    expect(near(pl.vertices[1], { x: 50, y: 0 })).toBe(true);
  });

  it('a radius on a fillet arc works as a new fillet: the arc stays on both lines, tangent, and the far ends stay', () => {
    const doc = filleted();
    const round = sketchRoundOf(get<'arc'>(doc, 'f')) as SketchRound;
    const res = applySketchTarget(doc, { type: 'round', round, radial: 'radius' }, { x: 50, y: 0 }, '20', { dimId: 'dr' });
    expect(res.status).toBe('driving');
    const f = get<'arc'>(res.doc, 'f');
    expect(f.radius).toBeCloseTo(20, 9);
    const { start, end } = arcEnds(res.doc, 'f');
    // The arc used to let go of both lines by 10.
    expect(near(start, get<'line'>(res.doc, 'a').p2)).toBe(true);
    expect(near(end, get<'line'>(res.doc, 'b').p1)).toBe(true);
    // Tangent: the lines are still horizontal / vertical and touch the arc at its ends.
    expect(near(get<'line'>(res.doc, 'a').p1, { x: 0, y: 0 })).toBe(true);
    expect(near(get<'line'>(res.doc, 'b').p2, { x: 50, y: 40 })).toBe(true);
    expect(near(f.center, { x: 30, y: 20 })).toBe(true);
    expect(near(start, { x: 30, y: 0 })).toBe(true);
    expect(near(end, { x: 50, y: 20 })).toBe(true);
  });

  it('a radius on a polyline fillet keeps the bend tangent and the far vertices in place', () => {
    const doc = docWith(P('pl', [[0, 0], [40, 0, Math.tan(Math.PI / 8)], [50, 10], [50, 40]]));
    const round = sketchRoundOf(get<'polyline'>(doc, 'pl'), { x: 47.07, y: 2.93 }) as SketchRound;
    expect(round).toMatchObject({ i: 1, j: 2 });
    const res = applySketchTarget(doc, { type: 'round', round, radial: 'radius' }, { x: 50, y: 0 }, '20', { dimId: 'dr' });
    expect(res.status).toBe('driving');
    const pl = get<'polyline'>(res.doc, 'pl');
    expect(near(pl.vertices[0], { x: 0, y: 0 })).toBe(true);
    expect(near(pl.vertices[1], { x: 30, y: 0 })).toBe(true);
    expect(near(pl.vertices[2], { x: 50, y: 20 })).toBe(true);
    expect(near(pl.vertices[3], { x: 50, y: 40 })).toBe(true);
    expect(bulgeToArc(pl.vertices[1], pl.vertices[2], pl.vertices[1].bulge!)!.radius).toBeCloseTo(20, 6);
  });

  it('a length on a line moves the line that meets it along, and keeps that line as long as it was', () => {
    const doc = corner();
    const res = applySketchTarget(doc, { type: 'edge', edge: edgeOf(doc, 'a', { x: 25, y: 0 }), orient: 'aligned' }, { x: 25, y: -10 }, '60', { dimId: 'dl' });
    expect(res.status).toBe('driving');
    expect(lineLen(res.doc, 'a')).toBeCloseTo(60, 6);
    expect(near(get<'line'>(res.doc, 'a').p2, get<'line'>(res.doc, 'b').p1)).toBe(true);
    expect(lineLen(res.doc, 'b')).toBeCloseTo(40, 6);
  });

  it('a closed shape of loose lines stays closed: every corner still meets after an angle change', () => {
    const doc = docWith(L('a', [0, 0], [50, 0]), L('b', [50, 0], [50, 40]), L('c', [50, 40], [0, 40]), L('d', [0, 40], [0, 0]));
    const t = angleTarget(doc, 'a', { x: 25, y: 0 }, 'b', { x: 50, y: 20 }, { x: 45, y: 5 });
    const res = applySketchTarget(doc, t, { x: 45, y: 5 }, '75', { dimId: 'da' });
    expect(res.status).toBe('driving');
    expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(75, 5);
    expect(cornersHold(doc, res.doc)).toBe(true);
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => get<'line'>(res.doc, id));
    expect(near(a.p2, b.p1) && near(b.p2, c.p1) && near(c.p2, d.p1) && near(d.p2, a.p1)).toBe(true);
  });

  it('a locked line is never moved: the other lines adapt to it', () => {
    const doc = {
      ...corner(),
      layers: [...corner().layers, { ...corner().layers[0], name: 'LOCKED', locked: true }],
    };
    doc.entities = [...doc.entities, L('c', [50, 40], [0, 40], { layer: 'LOCKED' })];
    const t = angleTarget(doc, 'a', { x: 25, y: 0 }, 'b', { x: 50, y: 20 }, { x: 45, y: 5 });
    const res = applySketchTarget(doc, t, { x: 45, y: 5 }, '60', { dimId: 'da' });
    expect(res.status).toBe('driving');
    expect(get<'line'>(res.doc, 'c')).toEqual(get<'line'>(doc, 'c'));
    expect(measureSketchTarget(refreshSketchTarget(res.doc, t)!)).toBeCloseTo(60, 5);
    expect(cornersHold(doc, res.doc)).toBe(true);
  });

  it('a radius that no longer fits between the lines changes nothing and says what to do', () => {
    const doc = filleted();
    const round = sketchRoundOf(get<'arc'>(doc, 'f')) as SketchRound;
    for (const lang of ['en', 'da'] as const) {
      const res = applySketchTarget(doc, { type: 'round', round, radial: 'radius' }, { x: 50, y: 0 }, '100', { dimId: 'dr', lang });
      expect(res.status).toBe('failed');
      expect(res.doc).toBe(doc);
      expect(res.conflict).toBe(true);
      expect(res.message).toMatch(lang === 'en' ? /no longer fits between its lines.*smaller value/ : /ikke længere være mellem sine linjer.*mindre værdi/);
    }
  });

  it('a value that would pull a corner apart changes nothing and says what to do', () => {
    // A chain longer than the joined group: the far joint cannot be kept, so the value is refused instead of tearing it.
    const ents: CadEntity[] = [L('a', [0, 0], [50, 0])];
    for (let k = 0; k < 60; k++) ents.push(L(`s${k}`, [50, k * 2], [50, k * 2 + 2]));
    const doc = docWith(...ents);
    const t = angleTarget(doc, 'a', { x: 25, y: 0 }, 's0', { x: 50, y: 1 }, { x: 45, y: 0.5 });
    const res = applySketchTarget(doc, t, { x: 45, y: 0.5 }, '60', { dimId: 'da', lang: 'en' });
    expect(res.status).toBe('failed');
    expect(res.doc).toBe(doc);
    expect(res.conflict).toBe(true);
    expect(res.message).toMatch(/pull apart a corner.*nothing was changed.*keep the dimension driven/);
  });

  it('a later value on the same dimension keeps the corner too (double-click / Parameters edit)', () => {
    const doc = corner();
    const t = angleTarget(doc, 'a', { x: 25, y: 0 }, 'b', { x: 50, y: 20 }, { x: 45, y: 5 });
    const placed = applySketchTarget(doc, t, { x: 45, y: 5 }, '60', { dimId: 'da' }).doc;
    const edited = trySketchDimensionValue(placed, 'da', '75', 'en');
    expect(edited.status).toBe('driving');
    expect(measureSketchTarget(refreshSketchTarget(edited.doc, t)!)).toBeCloseTo(75, 5);
    expect(near(get<'line'>(edited.doc, 'a').p2, get<'line'>(edited.doc, 'b').p1)).toBe(true);
    expect(lineLen(edited.doc, 'b')).toBeCloseTo(40, 6);
  });

  // User Test round 2 (skitsemaal-hjoerne-01): B1 a length tilted its edge, B2 a too-big polyline fillet was applied,
  // B3 edges nobody dimensioned changed length without a word.
  const midOf = (doc: CadDocument, id: string): Point2D => {
    const l = get<'line'>(doc, id);
    return { x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 };
  };
  const lengthOn = (doc: CadDocument, id: string, at: Point2D, value: string) =>
    applySketchTarget(doc, { type: 'edge', edge: edgeOf(doc, id, at), orient: 'aligned' }, { x: at.x, y: at.y - 10 }, value, { dimId: 'dl', lang: 'en' });
  const rectangle = () => docWith(L('a', [0, 0], [60, 0]), L('b', [60, 0], [60, 40]), L('c', [60, 40], [0, 40]), L('d', [0, 40], [0, 0]));

  it('a length moves the edge it meets along without turning either one (no tilt, no swing)', () => {
    const doc = docWith(L('a', [0, 0], [60, 0]), L('b', [60, 0], [60, 40]));
    const res = lengthOn(doc, 'a', { x: 30, y: 0 }, '80');
    expect(res.status).toBe('driving');
    expect(near(get<'line'>(res.doc, 'a').p1, { x: 0, y: 0 })).toBe(true);
    expect(near(get<'line'>(res.doc, 'a').p2, { x: 80, y: 0 })).toBe(true);
    expect(near(get<'line'>(res.doc, 'b').p1, { x: 80, y: 0 })).toBe(true);
    expect(near(get<'line'>(res.doc, 'b').p2, { x: 80, y: 40 })).toBe(true);
    // Only the dimensioned edge changed length, so there is nothing to tell.
    expect(res.message).toBeUndefined();
  });

  it('a length on a rectangle of loose lines keeps it a rectangle and says that the opposite side changed too', () => {
    const doc = rectangle();
    const res = lengthOn(doc, 'a', { x: 30, y: 0 }, '80');
    expect(res.status).toBe('driving');
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => get<'line'>(res.doc, id));
    expect([a.p1, a.p2, b.p2, c.p2].every((p, k) => near(p, [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 40 }, { x: 0, y: 40 }][k]))).toBe(true);
    expect(cornersHold(doc, res.doc)).toBe(true);
    expect(near(d.p1, { x: 0, y: 40 }) && near(d.p2, { x: 0, y: 0 })).toBe(true);
    expect(res.message).toMatch(/edges you did not dimension changed length too.*Ctrl\+Z/);
  });

  it('a length on a polyline edge keeps the polyline square', () => {
    const doc = docWith(P('pl', [[0, 0], [60, 0], [60, 40]]));
    const res = lengthOn(doc, 'pl', { x: 30, y: 0 }, '80');
    expect(res.status).toBe('driving');
    const v = get<'polyline'>(res.doc, 'pl').vertices;
    expect(near(v[0], { x: 0, y: 0 }) && near(v[1], { x: 80, y: 0 }) && near(v[2], { x: 80, y: 40 })).toBe(true);
  });

  it('a radius that no longer fits a polyline fillet changes nothing and says what to do', () => {
    const doc = docWith(P('pl', [[0, 0], [30, 0, Math.tan(Math.PI / 8)], [40, 10], [40, 30]]));
    const round = sketchRoundOf(get<'polyline'>(doc, 'pl'), { x: 37.07, y: 2.93 }) as SketchRound;
    expect(round).toMatchObject({ i: 1, j: 2 });
    const res = applySketchTarget(doc, { type: 'round', round, radial: 'radius' }, { x: 40, y: 0 }, '100', { dimId: 'dr', lang: 'en' });
    expect(res.status).toBe('failed');
    expect(res.doc).toBe(doc);
    expect(res.message).toMatch(/no longer fits between its lines/);
    // A radius that fits still works.
    expect(applySketchTarget(doc, { type: 'round', round, radial: 'radius' }, { x: 40, y: 0 }, '20', { dimId: 'dr' }).status).toBe('driving');
  });

  it('a second angle that a closed outline can only meet by changing other edges says so', () => {
    const doc = rectangle();
    const first = applySketchTarget(doc, angleTarget(doc, 'a', { x: 30, y: 0 }, 'b', { x: 60, y: 20 }, { x: 55, y: 5 }), { x: 55, y: 5 }, '100', { dimId: 'd1', lang: 'en' });
    expect(first.status).toBe('driving');
    expect(first.message).toBeUndefined();
    const placed = first.doc;
    const corner2 = get<'line'>(placed, 'b').p2;
    const inside = { x: corner2.x - 5, y: corner2.y - 5 };
    const t2 = angleTarget(placed, 'b', midOf(placed, 'b'), 'c', midOf(placed, 'c'), inside);
    const second = applySketchTarget(placed, t2, inside, '75', { dimId: 'd2', lang: 'en' });
    expect(second.status).toBe('driving');
    expect(cornersHold(placed, second.doc)).toBe(true);
    expect(second.message).toMatch(/edges you did not dimension changed length too/);
  });

  it('an angle moves the next edge along without turning it (loose lines and a polyline)', () => {
    // User Test R3: LINE 0,0 → 50,0 → 50,40 → 90,40, angle 60° at 50,0 left the third edge at 7,67° instead of level.
    const lines = docWith(L('a', [0, 0], [50, 0]), L('b', [50, 0], [50, 40]), L('c', [50, 40], [90, 40]));
    const res = applySketchTarget(lines, angleTarget(lines, 'a', { x: 25, y: 0 }, 'b', { x: 50, y: 20 }, { x: 45, y: 5 }), { x: 45, y: 5 }, '60', { dimId: 'da' });
    expect(res.status).toBe('driving');
    const [a, b, c] = ['a', 'b', 'c'].map((id) => get<'line'>(res.doc, id));
    expect(near(a.p1, { x: 0, y: 0 }) && near(a.p2, { x: 50, y: 0 })).toBe(true);
    expect(near(b.p2, c.p1)).toBe(true);
    expect(lineLen(res.doc, 'b')).toBeCloseTo(40, 6);
    expect(lineLen(res.doc, 'c')).toBeCloseTo(40, 6);
    expect(c.p2.y - c.p1.y).toBeCloseTo(0, 6);
    expect(c.p2.x - c.p1.x).toBeCloseTo(40, 6);
    expect(res.message).toBeUndefined();

    const pl = docWith(P('pl', [[0, 0], [50, 0], [50, 40], [90, 40]]));
    const res2 = applySketchTarget(pl, angleTarget(pl, 'pl', { x: 25, y: 0 }, 'pl', { x: 50, y: 20 }, { x: 45, y: 5 }), { x: 45, y: 5 }, '60', { dimId: 'da' });
    expect(res2.status).toBe('driving');
    const v = get<'polyline'>(res2.doc, 'pl').vertices;
    expect(near(v[0], { x: 0, y: 0 }) && near(v[1], { x: 50, y: 0 })).toBe(true);
    expect(v[3].y - v[2].y).toBeCloseTo(0, 6);
    expect(v[3].x - v[2].x).toBeCloseTo(40, 6);
  });

  it('is one Undo step in the command, and saves and reopens as the same drawing', () => {
    const doc = corner();
    const pick = startCommand('SKETCHDIM', doc, new Set()).nextState!;
    const edgePlace = handleCommandPoint(pick, { x: 25, y: 0 }, doc, 0.5).nextState!;
    const second = handleCommandInput(edgePlace, 'ANGLE', doc, null, 2).nextState!;
    const anglePlace = handleCommandPoint(second, { x: 50, y: 20 }, doc, 0.5).nextState!;
    const value = handleCommandPoint(anglePlace, { x: 45, y: 5 }, doc, 0.5).nextState!;
    const done = handleCommandInput(value, '60', doc, null, 2);
    expect(done.pushUndo).toBe(true);
    const after = done.docPatch!(doc);
    // One patch holds the geometry, the rule and the joins: one Undo returns `doc`.
    expect(near(get<'line'>(after, 'a').p2, get<'line'>(after, 'b').p1)).toBe(true);
    expect(after.constraints?.map((c) => c.kind).sort()).toEqual(['angle', 'coincident']);
    const reopened = deserializeProject(serializeProject(after));
    for (const id of ['a', 'b']) expect(get<'line'>(reopened, id)).toEqual(get<'line'>(after, id));
    expect(reopened.constraints).toEqual(after.constraints);
  });
});
