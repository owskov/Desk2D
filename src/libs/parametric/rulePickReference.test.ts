/**
 * Rules on a single part: the right edge, the right point and a clear reference (bindinger-valg-01).
 *
 * Found by blind users on a plate with a hole and on a bracket with an end arc and a hole: a click on the centre of
 * the hole was refused by Horizontal / Vertical distance, so the hole could only be placed from its rim. Every check
 * measures the geometry after the change, in millimetres and in inches.
 */
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type CadUnit } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { updateRuleKeepingCorners } from './sketchDimension';

interface Run {
  doc: CadDocument;
  logs: string[];
  prompts: string[];
  state: ActiveCommandState | null;
  undoSteps: number;
}

/** Start `cmd` with `selected`, click `clicks`, then type `values`. Applied the way the app applies it. */
/** Pick distance: about 1 mm on screen at a normal zoom, in the drawing's own unit. */
const pickTol = (doc: CadDocument) => (doc.settings.units === 'in' ? 1 / 25.4 : 1);

function run(doc: CadDocument, cmd: string, selected: string[], clicks: Point2D[], values: string[] = []): Run {
  const logs: string[] = [];
  const prompts: string[] = [];
  let undoSteps = 0;
  let out = doc;
  const started = startCommand(cmd, doc, new Set(selected));
  logs.push(...(started.logs ?? []));
  if (started.docPatch) {
    out = started.docPatch(out);
    if (started.pushUndo) undoSteps++;
  }
  let state = started.nextState ?? null;
  if (state) prompts.push(state.prompt);
  const take = (r: ReturnType<typeof handleCommandPoint>) => {
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      out = r.docPatch(out);
      if (r.pushUndo) undoSteps++;
    }
    state = r.nextState ?? null;
    if (state) prompts.push(state.prompt);
  };
  for (const pt of clicks) if (state) take(handleCommandPoint(state, pt, out, pickTol(out)));
  for (const v of values) if (state) take(handleCommandInput(state, v, out, null, 1));
  return { doc: out, logs, prompts, state, undoSteps };
}

const r6 = (n: number) => Number(n.toFixed(6)) + 0;
const ent = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as CadEntity;
const centre = (doc: CadDocument, id: string) => {
  const e = ent(doc, id);
  if (e.type !== 'circle' && e.type !== 'arc') throw new Error(`${id} is not round`);
  return [r6(e.center.x), r6(e.center.y)];
};
const corners = (doc: CadDocument, id: string) => {
  const e = ent(doc, id);
  if (e.type !== 'polyline') throw new Error(`${id} is not a polyline`);
  return e.vertices.map((v) => [r6(v.x), r6(v.y)]);
};

/** A plate W × H drawn with RECTANG and a Ø hole drawn with CIRCLE, the way a user draws them. */
function plateWithHole(units: CadUnit, w: number, h: number, hx: number, hy: number, r: number) {
  let doc = createBlankDocument('Plate', units);
  doc = run(doc, 'RECTANG', [], [{ x: 0, y: 0 }, { x: w, y: h }]).doc;
  doc = run(doc, 'CIRCLE', [], [{ x: hx, y: hy }, { x: hx + r, y: hy }]).doc;
  const [plate, hole] = doc.entities.map((e) => e.id);
  return { doc, plate, hole };
}

const UNITS: Array<{ units: CadUnit; k: number }> = [
  { units: 'mm', k: 1 },
  { units: 'in', k: 1 / 25.4 },
];

describe.each(UNITS)('Horizontal / Vertical distance to the centre of a hole ($units)', ({ units, k }) => {
  const s = (n: number) => r6(n * k);
  const fmt = (n: number) => (n * k).toFixed(createBlankDocument('x', units).settings.precision);

  it('K4: a selected plate suggests its height, never 0.00 (already right on udvikling, kept)', () => {
    const { doc, plate } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCVERT', [plate], [], [String(s(80))]);
    expect(r.prompts[0]).toContain(`<${fmt(60)}>`);
    expect(r.prompts.join('\n')).not.toMatch(/<0\.0+>/);
    expect(corners(r.doc, plate)).toEqual([[0, 0], [s(120), 0], [s(120), s(80)], [0, s(80)]]);
    expect(r.undoSteps).toBe(1);
  });

  it('K4: the left edge, then a click on the centre of the hole → the hole is placed from its centre', () => {
    const { doc, plate, hole } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(35))]);
    expect(r.prompts.at(-1)).toContain(`<${fmt(20)}>`);
    expect(r.logs.join('\n')).not.toMatch(/inside a circle/);
    expect(centre(r.doc, hole)).toEqual([s(35), s(30)]);
    expect(corners(r.doc, plate)).toEqual(corners(doc, plate));
    expect(r.undoSteps).toBe(1);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'horizontalDist')!;
    expect(c.entityIds).toEqual([plate, hole]);
    expect(c.pointIndices?.[1]).toBe(2);
  });

  it('K4: the centre first, then the edge, works the same', () => {
    const { doc, plate, hole } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCVERT', [], [{ x: s(20), y: s(30) }, { x: s(60), y: 0 }], [String(s(15))]);
    expect(r.prompts[1]).toMatch(/second object/);
    expect(centre(r.doc, hole)).toEqual([s(20), s(15)]);
    expect(corners(r.doc, plate)).toEqual(corners(doc, plate));
    expect(r.undoSteps).toBe(1);
  });

  it('K4: a smaller or larger value never puts the hole on the other side of the edge', () => {
    const base = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    // From the left edge: 4 stays right of it, not at −4.
    let r = run(base.doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(4))]);
    expect(centre(r.doc, base.hole)).toEqual([s(4), s(30)]);
    // From the right edge: 90 stays left of it (x = 30), not right of it (x = 210).
    r = run(base.doc, 'DCHORIZ', [], [{ x: s(120), y: s(30) }, { x: s(20), y: s(30) }], [String(s(90))]);
    expect(centre(r.doc, base.hole)).toEqual([s(30), s(30)]);
    // From the top edge: 45 stays below it (y = 15).
    r = run(base.doc, 'DCVERT', [], [{ x: s(60), y: s(60) }, { x: s(20), y: s(30) }], [String(s(45))]);
    expect(centre(r.doc, base.hole)).toEqual([s(20), s(15)]);
  });

  it('K4: a longer plate keeps the hole at its distance from the left edge', () => {
    const base = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    let doc = run(base.doc, 'AUTOCONSTRAINT', [base.plate], []).doc;
    doc = run(doc, 'DCHORIZ', [base.plate], [], [String(s(120))]).doc;
    doc = run(doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(20))]).doc;
    const width = (doc.constraints ?? []).find((c) => c.kind === 'horizontalDist' && c.entityIds.length === 1)!;
    const kept = updateRuleKeepingCorners(doc, width.id, { expression: String(s(160)), targetValue: s(160) }, 'en');
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(corners(kept.doc, base.plate)).toEqual([[0, 0], [s(160), 0], [s(160), s(60)], [0, s(60)]]);
    expect(centre(kept.doc, base.hole)).toEqual([s(20), s(30)]);
  });

  it('K8: the centre of the end arc of a bracket can be clicked too', () => {
    let doc = createBlankDocument('Bracket', units);
    const line = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    doc = {
      ...doc,
      entities: [
        { ...line, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: s(62) } },
        { ...line, id: 'a', type: 'arc', center: { x: s(100), y: s(31) }, radius: s(31), startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      ] as CadEntity[],
    };
    const r = run(doc, 'DCHORIZ', [], [{ x: s(100), y: s(31) }, { x: 0, y: s(20) }], [String(s(90))]);
    expect(r.prompts[1]).toMatch(/second object/);
    expect(r.prompts.at(-1)).toContain(`<${fmt(100)}>`);
    expect(centre(r.doc, 'a')).toEqual([s(90), s(31)]);
    expect(r.undoSteps).toBe(1);
  });
});

describe.each(UNITS)('Concentric keeps the end arc in its outline ($units)', ({ units, k }) => {
  const s = (v: number) => r6(v * k);
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  /** A bracket: three straight edges and an end arc that touch at their ends, plus a free hole off the arc centre. */
  const bracket = (dx = 0, prefix = '') => [
    { ...base, id: `${prefix}b`, type: 'line', p1: { x: s(dx), y: 0 }, p2: { x: s(dx + 100), y: 0 } },
    { ...base, id: `${prefix}l`, type: 'line', p1: { x: s(dx), y: 0 }, p2: { x: s(dx), y: s(62) } },
    { ...base, id: `${prefix}t`, type: 'line', p1: { x: s(dx), y: s(62) }, p2: { x: s(dx + 100), y: s(62) } },
    { ...base, id: `${prefix}a`, type: 'arc', center: { x: s(dx + 100), y: s(31) }, radius: s(31), startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
  ];
  const withHole = () => {
    const doc = createBlankDocument('Bracket', units);
    return {
      ...doc,
      entities: [...bracket(), { ...base, id: 'h', type: 'circle', center: { x: s(93), y: s(36) }, radius: s(10) }] as CadEntity[],
    };
  };
  const lines = (doc: CadDocument) => ['b', 'l', 't'].map((id) => JSON.stringify(ent(doc, id)));

  it('K8: the prompts say which object stays and which one moves', () => {
    const r = run(withHole(), 'GCCONCENTRIC', [], [{ x: s(93), y: s(46) }]);
    expect(r.prompts[0]).toMatch(/stays/);
    expect(r.prompts[1]).toMatch(/adjust/);
  });

  it('K8: hole first, then the end arc → the arc stays in the outline and the hole moves to its centre', () => {
    const doc = withHole();
    const r = run(doc, 'GCCONCENTRIC', [], [{ x: s(93), y: s(46) }, { x: s(131), y: s(31) }]);
    expect(centre(r.doc, 'a')).toEqual([s(100), s(31)]);
    expect(centre(r.doc, 'h')).toEqual([s(100), s(31)]);
    expect(lines(r.doc)).toEqual(lines(doc));
    expect(r.logs.join('\n')).toMatch(/outline/);
    expect(r.undoSteps).toBe(1);
  });

  it('K8: the end arc first, then the hole → the hole moves to the arc centre', () => {
    const doc = withHole();
    const r = run(doc, 'GCCONCENTRIC', [], [{ x: s(131), y: s(31) }, { x: s(93), y: s(46) }]);
    expect(centre(r.doc, 'a')).toEqual([s(100), s(31)]);
    expect(centre(r.doc, 'h')).toEqual([s(100), s(31)]);
    expect(lines(r.doc)).toEqual(lines(doc));
    expect(r.undoSteps).toBe(1);
  });

  it('K8: two end arcs in two outlines → refused with a reason, and nothing changes', () => {
    const doc = { ...createBlankDocument('Two brackets', units), entities: [...bracket(), ...bracket(200, 'q')] as CadEntity[] };
    const r = run(doc, 'GCCONCENTRIC', [], [{ x: s(131), y: s(31) }, { x: s(331), y: s(31) }]);
    expect(r.doc.entities).toEqual(doc.entities);
    expect(r.doc.constraints ?? []).toEqual([]);
    expect(r.undoSteps).toBe(0);
    expect(r.logs.join('\n')).toMatch(/outline/);
  });

  it('two free circles: the first stays, the second moves (as before)', () => {
    const doc = {
      ...createBlankDocument('Holes', units),
      entities: [
        { ...base, id: 'c1', type: 'circle', center: { x: 0, y: 0 }, radius: s(10) },
        { ...base, id: 'c2', type: 'circle', center: { x: s(40), y: s(5) }, radius: s(4) },
      ] as CadEntity[],
    };
    const r = run(doc, 'GCCONCENTRIC', [], [{ x: s(10), y: 0 }, { x: s(44), y: s(5) }]);
    expect(centre(r.doc, 'c1')).toEqual([0, 0]);
    expect(centre(r.doc, 'c2')).toEqual([0, 0]);
    expect(r.undoSteps).toBe(1);
  });
});

describe('Concentric from the Builder keeps the end arc in its outline', () => {
  it('hole, then arc, with the Builder pick → the hole moves, the outline stays closed', async () => {
    const { tryApplyConstraintSafely } = await import('./constraintHelpers');
    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    const doc = {
      ...createBlankDocument('Bracket', 'mm'),
      entities: [
        { ...base, id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...base, id: 't', type: 'line', p1: { x: 0, y: 62 }, p2: { x: 100, y: 62 } },
        { ...base, id: 'a', type: 'arc', center: { x: 100, y: 31 }, radius: 31, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
        { ...base, id: 'h', type: 'circle', center: { x: 93, y: 36 }, radius: 10 },
      ] as CadEntity[],
    };
    const out = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'concentric', entityIds: ['h', 'a'] });
    expect(out.ok).toBe(true);
    expect(centre(out.doc, 'a')).toEqual([100, 31]);
    expect(centre(out.doc, 'h')).toEqual([100, 31]);
    expect(out.note).toMatch(/outline/);
  });
});

describe.each(UNITS)('Auto constrain joins every open corner of a rough sketch ($units)', ({ units, k }) => {
  const s = (v: number) => r6(v * k);
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  const gap = (doc: CadDocument, a: string, ia: number, b: string, ib: number) => {
    const end = (e: CadEntity, i: number): Point2D => {
      if (e.type === 'line') return i === 0 ? e.p1 : e.p2;
      if (e.type === 'arc') {
        const ang = i === 0 ? e.startAngle : e.endAngle;
        return { x: e.center.x + e.radius * Math.cos(ang), y: e.center.y + e.radius * Math.sin(ang) };
      }
      throw new Error('no end');
    };
    const p = end(ent(doc, a), ia), q = end(ent(doc, b), ib);
    return Math.hypot(p.x - q.x, p.y - q.y);
  };
  /** A bracket sketched by hand: the ends almost meet (gaps of 0.05–1.5 mm), only the bottom-left corner is exact. */
  const roughBracket = () => ({
    ...createBlankDocument('Rough bracket', units),
    entities: [
      { ...base, id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: s(100), y: s(0.05) } },
      { ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: s(-1), y: s(60) } },
      { ...base, id: 't', type: 'line', p1: { x: s(-1), y: s(61.5) }, p2: { x: s(100), y: s(62) } },
      { ...base, id: 'a', type: 'arc', center: { x: s(100), y: s(31) }, radius: s(31), startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
    ] as CadEntity[],
  });

  it('K8: all four corners are joined and closed, not only the exact one', () => {
    const doc = roughBracket();
    const r = run(doc, 'AUTOCONSTRAINT', ['b', 'l', 't', 'a'], []);
    const joins = (r.doc.constraints ?? []).filter((c) => c.kind === 'coincident');
    expect(joins).toHaveLength(4);
    const tol = 1e-5; // the solver closes to 1e-6 of a drawing unit
    expect(gap(r.doc, 'b', 0, 'l', 0)).toBeLessThan(tol);
    expect(gap(r.doc, 'l', 1, 't', 0)).toBeLessThan(tol);
    expect(gap(r.doc, 't', 1, 'a', 1)).toBeLessThan(tol);
    expect(gap(r.doc, 'b', 1, 'a', 0)).toBeLessThan(tol);
    expect(r.undoSteps).toBe(1);
  });

  it('two separate plates a little apart are never joined', () => {
    const plate = (id: string, x: number) => ({
      ...base, id, type: 'polyline', closed: true,
      vertices: [{ x: s(x), y: 0 }, { x: s(x + 50), y: 0 }, { x: s(x + 50), y: s(30) }, { x: s(x), y: s(30) }],
    });
    const doc = { ...createBlankDocument('Plates', units), entities: [plate('p', 0), plate('q', 51)] as CadEntity[] };
    const r = run(doc, 'AUTOCONSTRAINT', ['p', 'q'], []);
    expect((r.doc.constraints ?? []).filter((c) => c.kind === 'coincident')).toHaveLength(0);
    expect(r.doc.entities).toEqual(doc.entities);
  });

  it('an end far from any other end stays open', () => {
    const doc = {
      ...createBlankDocument('Lines', units),
      entities: [
        { ...base, id: 'm', type: 'line', p1: { x: 0, y: 0 }, p2: { x: s(40), y: 0 } },
        { ...base, id: 'n', type: 'line', p1: { x: s(50), y: s(1) }, p2: { x: s(50), y: s(40) } },
      ] as CadEntity[],
    };
    const r = run(doc, 'AUTOCONSTRAINT', ['m', 'n'], []);
    expect((r.doc.constraints ?? []).filter((c) => c.kind === 'coincident')).toHaveLength(0);
    expect(ent(r.doc, 'm')).toEqual(ent(doc, 'm'));
  });
});

describe.each(UNITS)('Coincident on a bracket with 10 rules is no false conflict ($units)', ({ units, k }) => {
  const s = (v: number) => r6(v * k);
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
  const rule = (id: string, kind: string, entityIds: string[], extra: Record<string, unknown> = {}) =>
    ({ id, category: ['horizontalDist', 'radius'].includes(kind) ? 'dimensional' : 'geometric', kind, entityIds, ...extra });
  /** The blind tester's bracket after H, V, Concentric, two Tangents, corner joins, dx = 130 and R31: only the top
   *  right corner is still open, and the bottom edge ends a little past the arc's lowest point. */
  const bracket = (): CadDocument => ({
    ...createBlankDocument('Bracket', units),
    entities: [
      { ...base, id: 'b', type: 'line', p1: { x: 0, y: s(-1) }, p2: { x: s(100.045), y: s(-1) } },
      { ...base, id: 'l', type: 'line', p1: { x: 0, y: s(-1) }, p2: { x: 0, y: s(61) } },
      { ...base, id: 't', type: 'line', p1: { x: 0, y: s(61) }, p2: { x: s(130), y: s(61) } },
      { ...base, id: 'a', type: 'arc', center: { x: s(100), y: s(30) }, radius: s(31), startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      { ...base, id: 'h', type: 'circle', center: { x: s(100), y: s(30) }, radius: s(10) },
    ] as CadEntity[],
    constraints: [
      rule('c1', 'horizontal', ['t']),
      rule('c2', 'horizontal', ['b']),
      rule('c3', 'vertical', ['l']),
      rule('c4', 'concentric', ['a', 'h']),
      rule('c5', 'tangent', ['t', 'a']),
      rule('c6', 'tangent', ['b', 'a']),
      rule('c7', 'coincident', ['b', 'l'], { pointIndices: [0, 0] }),
      rule('c8', 'horizontalDist', ['t'], { pointIndices: [0, 1], targetValue: s(130), expression: String(s(130)) }),
      rule('c9', 'radius', ['a'], { targetValue: s(31), expression: String(s(31)) }),
      rule('c10', 'coincident', ['l', 't'], { pointIndices: [1, 0] }),
    ] as CadDocument['constraints'],
  });

  it('K8: joining the top edge to the arc end moves the arc out to the edge, and the bottom edge follows', () => {
    const doc = bracket();
    const r = run(doc, 'GCCOINCIDENT', [], [{ x: s(130), y: s(61) }, { x: s(100), y: s(61) }]);
    expect(r.logs.join('\n')).not.toMatch(/Cannot|conflict/i);
    expect(r.doc.constraints).toHaveLength(11);
    for (const id of ['a', 'h']) {
      const [x, y] = centre(r.doc, id);
      expect(x).toBeCloseTo(s(130), 5);
      expect(y).toBeCloseTo(s(30), 5);
    }
    const b = ent(r.doc, 'b');
    const t = ent(r.doc, 't');
    if (b.type !== 'line' || t.type !== 'line') throw new Error('lines expected');
    [t.p1.x, t.p1.y, t.p2.x, t.p2.y].forEach((v, i) => expect(v).toBeCloseTo([0, s(61), s(130), s(61)][i], 5));
    [b.p1.x, b.p1.y, b.p2.y].forEach((v, i) => expect(v).toBeCloseTo([0, s(-1), s(-1)][i], 5));
    expect(b.p2.x).toBeGreaterThanOrEqual(s(130) - 1e-6);
    expect(r.undoSteps).toBe(1);
  });
  it('K8: when rules clash, the message names them, nothing changes and the prompt moves on', () => {
    const joined = run(bracket(), 'GCCOINCIDENT', [], [{ x: s(130), y: s(61) }, { x: s(100), y: s(61) }]).doc;
    const upright = run(joined, 'GCVERTICAL', [], [{ x: s(60), y: s(-1) }]);
    expect(upright.logs.join('\n')).toMatch(/Horizontal/);
    expect(upright.logs.join('\n')).toMatch(/Nothing changed/);
    expect(upright.doc).toBe(joined);
    expect(upright.state?.name).toBe('GCVERTICAL');
    expect(upright.state?.prompt).toMatch(/click an object/);
    const taller = run(joined, 'DCVERT', [], [{ x: 0, y: s(30) }], [String(s(80)), 'CANCEL']);
    expect(taller.logs.join('\n')).toMatch(/Radius = /);
    expect(taller.prompts.some((p) => /Remove "Radius/.test(p))).toBe(true);
    expect(taller.state).toBeNull();
    expect(taller.doc).toBe(joined);
    expect(taller.undoSteps).toBe(0);
  });
});
