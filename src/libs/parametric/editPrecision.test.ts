/**
 * parametrik-rest-01: an edit of a bound sketch lands exactly where the user put it when the rules allow it.
 *
 * Before, the commit re-solve held the edited objects only for its first 48 iterations and then let them drift: MOVE of
 * one bound edge 5 to the right moved the rectangle 4.9766 in the app (4.999997 here), and a grip drag of a corner of an
 * edge with a length rule snapped the corner back. Now the points the user moved are held until the rules are met, and
 * when the rules do not allow the exact position the result is the nearest one that keeps them, with a note.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type ParametricConstraint } from '../core/types';
import { applyEntityGripMove } from '../core/entityOps';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { computeSolveScope, solveConstraintsSafe, solveGripPreviewComponent } from './dofAnalyzer';
import { solveConstraints } from './solver';
import { updateRuleKeepingCorners } from './sketchDimension';
import { planBoundGrip } from './boundGrip';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number], layer = '0'): CadEntity =>
  ({ ...base, layer, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const C = (id: string, c: [number, number], r: number): CadEntity =>
  ({ ...base, id, type: 'circle', center: { x: c[0], y: c[1] }, radius: r }) as CadEntity;
type Line = Extract<CadEntity, { type: 'line' }>;
const line = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as Line;
const circle = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as Extract<CadEntity, { type: 'circle' }>;
const IDS = ['b', 'r', 't', 'l'];
const NEAR = 1e-6;
const NOTE = /could not be placed exactly|kunne ikke placeres præcist/;

/** The app's commit step 3 for an edit `prev → next` (computeSolveScope → solveConstraintsSafe), with its warning. */
function commit(prev: CadDocument, next: CadDocument, priority?: ReadonlySet<string>): { doc: CadDocument; logs: string[] } {
  if ((next.constraints?.length ?? 0) === 0) return { doc: next, logs: [] };
  const scope = computeSolveScope(prev, next, priority);
  if (!scope.fullSolve && !scope.priorityEntityIds && !scope.scopeEntityIds) return { doc: next, logs: [] };
  const solved = solveConstraintsSafe(next, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
  const logs = solved.warning ? [solved.warning] : [];
  return { doc: solved.rolledBack ? prev : solved.doc, logs };
}

/** Run a command with selection, clicks and typed values; apply its patch and the commit's re-solve like the app. */
function run(doc: CadDocument, cmd: string, opts: { selected?: string[]; clicks?: Array<[number, number]>; inputs?: string[] } = {}) {
  const logs: string[] = [];
  let cur = doc;
  const apply = (r: ReturnType<typeof startCommand>) => {
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      const next = r.docPatch(cur);
      if (!r.preSolved) {
        const c = commit(cur, next);
        logs.push(...c.logs);
        cur = c.doc;
      } else cur = next;
    }
    return r.nextState ?? null;
  };
  let state = apply(startCommand(cmd, cur, new Set(opts.selected ?? [])));
  for (const [x, y] of opts.clicks ?? []) if (state) state = apply(handleCommandPoint(state, { x, y }, cur, 1));
  for (const v of opts.inputs ?? []) if (state) state = apply(handleCommandInput(state, v, cur, null, 1));
  return { doc: cur, logs };
}

/**
 * Grip drag as the app commits it (onGripCommit): a bound figure keeps its origin (`planBoundGrip`,
 * greb-paa-bundet-01); other objects get the ordinary commit with priority on the dragged object.
 */
function grip(doc: CadDocument, id: string, gripId: string, to: [number, number]) {
  const target = doc.entities.find((e) => e.id === id)!;
  const moved = applyEntityGripMove(target, gripId, { x: to[0], y: to[1] });
  const preview = solveGripPreviewComponent(doc, target, moved);
  const bound = planBoundGrip(doc, id, gripId, { x: to[0], y: to[1] });
  if (bound.kind === 'held' || bound.kind === 'rejected') return { doc, logs: [bound.message], preview };
  if (bound.kind === 'moved') return { doc: bound.doc, logs: bound.note ? [bound.note] : [], preview };
  const next = { ...doc, entities: doc.entities.map((e) => (e.id === id ? moved : e)) };
  return { ...commit(doc, next, new Set([id])), preview };
}

/** 60 × 40 rectangle of four lines with Auto Constrain (4 joins, 2 Horizontal, 2 Vertical) and bottom length 60. */
function boundRect(opts: { length?: string | false; parameters?: CadDocument['parameters']; layers?: Record<string, string> } = {}): CadDocument {
  let doc = createBlankDocument();
  const layer = (id: string) => opts.layers?.[id] ?? '0';
  doc.entities = [L('b', [0, 0], [60, 0], layer('b')), L('r', [60, 0], [60, 40], layer('r')), L('t', [60, 40], [0, 40], layer('t')), L('l', [0, 40], [0, 0], layer('l'))];
  if (opts.parameters) doc = { ...doc, parameters: opts.parameters };
  doc = run(doc, 'AUTOCONSTRAINT', { selected: IDS, inputs: [''] }).doc;
  if (opts.length !== false) doc = run(doc, 'DCDISTANCE', { clicks: [[30, 0]], inputs: [opts.length ?? '60'] }).doc;
  expect(doc.constraints).toHaveLength(opts.length === false ? 8 : 9);
  return doc;
}

const withRules = (doc: CadDocument, ...rules: ParametricConstraint[]): CadDocument => ({ ...doc, constraints: [...(doc.constraints ?? []), ...rules] });
const rule = (id: string, kind: ParametricConstraint['kind'], entityIds: string[], extra: Partial<ParametricConstraint> = {}): ParametricConstraint =>
  ({ id, category: ['distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter', 'angle'].includes(kind) ? 'dimensional' : 'geometric', kind, entityIds, ...extra }) as ParametricConstraint;

/** Every rule of the drawing holds (residual ≤ 1e-6, nothing moved by the check). */
function holds(doc: CadDocument): boolean {
  return solveConstraints(doc, 0, NEAR, { skipAssociativeSync: true }).converged;
}

/** Every end point of the four edges moved by (dx, dy) from the 60 × 40 rectangle at the origin. */
function expectRectAt(doc: CadDocument, dx: number, dy: number, w = 60, h = 40) {
  const want: Record<string, [[number, number], [number, number]]> = {
    b: [[0, 0], [w, 0]], r: [[w, 0], [w, h]], t: [[w, h], [0, h]], l: [[0, h], [0, 0]],
  };
  for (const id of IDS) {
    const e = line(doc, id);
    const [p, q] = want[id];
    for (const [got, exp] of [[e.p1, p], [e.p2, q]] as const) {
      expect(Math.abs(got.x - (exp[0] + dx)), `${id} x`).toBeLessThanOrEqual(NEAR);
      expect(Math.abs(got.y - (exp[1] + dy)), `${id} y`).toBeLessThanOrEqual(NEAR);
    }
  }
}

describe('an edit of a bound sketch lands exactly (parametrik-rest-01, P1–P12)', () => {
  it('P1 MOVE of one bound edge 5 to the right moves the whole figure 5', () => {
    const r = run(boundRect(), 'MOVE', { selected: ['b'], clicks: [[0, 0], [5, 0]] });
    expectRectAt(r.doc, 5, 0);
    expect(holds(r.doc)).toBe(true);
    expect(r.logs.join(' ')).not.toMatch(NOTE);
  });

  it('P2 MOVE of the bound edge down: the edge lands exactly, the sides stretch, the top stays', () => {
    const r = run(boundRect(), 'MOVE', { selected: ['b'], clicks: [[0, 0], [0, -5]] });
    expectRectAt(r.doc, 0, -5, 60, 45);
    expect(holds(r.doc)).toBe(true);
  });

  // greb-paa-bundet-01 replaces the earlier slide (the whole rectangle moved 5 with the corner): a grip never moves a
  // bound figure off its origin. The length 60 holds the corner, so nothing changes and the message names it.
  it('P3 grip drag of a corner of an edge with a length rule: the figure stays and the length is named', () => {
    const g = grip(boundRect(), 'b', 'p2', [65, 0]);
    expectRectAt(g.doc, 0, 0);
    expect(holds(g.doc)).toBe(true);
    expect(g.logs.join(' ')).toMatch(/^Nothing changed: "Length \/ distance.*60.*" holds this point/);
    // Up and down the height is free: the corner follows and the origin stays.
    const up = grip(boundRect(), 'r', 'p2', [60, 50]);
    expectRectAt(up.doc, 0, 0, 60, 50);
    expect(up.logs.join(' ')).not.toMatch(NOTE);
  });

  it('P4 grip drag of a corner without a length rule widens the rectangle and leaves the left side', () => {
    const g = grip(boundRect({ length: false }), 'b', 'p2', [65, 0]);
    expectRectAt(g.doc, 0, 0, 65, 40);
    expect(holds(g.doc)).toBe(true);
  });

  // stretch-bunden-plade replaces the earlier slide (the whole rectangle moved 5): stretching a plain-number length
  // rule updates the length to 65 and keeps the figure on its origin.
  it('P5 STRETCH of the right side by 5: updates plain length 60 → 65 and keeps the origin', () => {
    const r = run(boundRect(), 'STRETCH', { clicks: [[55, -5], [70, 45], [0, 0], [5, 0]] });
    expectRectAt(r.doc, 0, 0, 65, 40);
    expect(r.doc.constraints?.find((c) => c.kind === 'distance')?.targetValue).toBe(65);
    expect(holds(r.doc)).toBe(true);
  });

  it('P5b STRETCH of the right side without a length rule widens the rectangle exactly', () => {
    const r = run(boundRect({ length: false }), 'STRETCH', { clicks: [[55, -5], [70, 45], [0, 0], [5, 0]] });
    expectRectAt(r.doc, 0, 0, 65, 40);
  });

  it('P6 changing the length 60 → 75 gives exactly 75 and a closed rectangle', () => {
    const doc = boundRect();
    const id = doc.constraints!.find((c) => c.kind === 'distance')!.id;
    const kept = updateRuleKeepingCorners(doc, id, { expression: '75', targetValue: 75 });
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    const b = line(kept.doc, 'b');
    expect(Math.abs(Math.hypot(b.p2.x - b.p1.x, b.p2.y - b.p1.y) - 75)).toBeLessThanOrEqual(NEAR);
    expect(holds(kept.doc)).toBe(true);
  });

  /** The rectangle with a circle r 10 tangent to the bottom and the left edge. */
  const withCircle = () => withRules(
    { ...boundRect(), entities: [...boundRect().entities, C('c', [10, 10], 10)] },
    rule('tb', 'tangent', ['c', 'b']),
    rule('tl', 'tangent', ['c', 'l']),
    rule('rc', 'radius', ['c'], { targetValue: 10, expression: '10' }),
  );

  it('P7 MOVE of a circle in the figure: its centre lands exactly and the figure follows', () => {
    const doc = withCircle();
    expect(holds(doc)).toBe(true);
    const r = run(doc, 'MOVE', { selected: ['c'], clicks: [[0, 0], [5, 0]] });
    expect(Math.abs(circle(r.doc, 'c').center.x - 15)).toBeLessThanOrEqual(NEAR);
    expect(Math.abs(circle(r.doc, 'c').center.y - 10)).toBeLessThanOrEqual(NEAR);
    expect(holds(r.doc)).toBe(true);
    expect(r.logs.join(' ')).not.toMatch(NOTE);
  });

  // greb-paa-bundet-01: the circle is tangent to the bottom and the left edge, so its centre can only move with the
  // whole figure; the figure keeps its origin and the drawing stays as it is (MOVE, P7, still moves it).
  it('P8 grip drag of the circle centre: the figure keeps its origin and the drawing is unchanged', () => {
    const doc = withCircle();
    const g = grip(doc, 'c', 'center', [15, 10]);
    expect(g.doc).toBe(doc);
    expect(holds(g.doc)).toBe(true);
    expect(g.logs.join(' ')).toMatch(/^Nothing changed/);
  });

  it('P9 MOVE of the whole figure moves everything exactly and keeps the rules', () => {
    const before = boundRect();
    const r = run(before, 'MOVE', { selected: IDS, clicks: [[0, 0], [20, 30]] });
    expectRectAt(r.doc, 20, 30);
    expect(r.doc.constraints).toEqual(before.constraints);
  });

  /** The rectangle with its left edge fixed (whole-object Fix). */
  const fixedLeft = () => withRules(boundRect(), rule('fx', 'fix', ['l']));

  it('P10 MOVE that the rules cannot allow: nearest result that keeps the rules, and the history says so', () => {
    const r = run(fixedLeft(), 'MOVE', { selected: ['b'], clicks: [[0, 0], [5, 0]] });
    expect(line(r.doc, 'l').p1).toEqual({ x: 0, y: 40 });
    expect(line(r.doc, 'l').p2).toEqual({ x: 0, y: 0 });
    expect(holds(r.doc)).toBe(true);
    expect(r.logs.join(' ')).toMatch(NOTE);
  });

  it('P11 grip drag that the rules cannot allow: nearest result and a note', () => {
    const g = grip(fixedLeft(), 'b', 'p2', [65, 0]);
    expect(line(g.doc, 'l').p2).toEqual({ x: 0, y: 0 });
    expect(holds(g.doc)).toBe(true);
    expect(g.logs.join(' ')).toMatch(NOTE);
  });

  // The preview skips the final polish below the tolerance, so it agrees with the commit to 1e-5 (far below a pixel).
  it('P12 the live grip preview shows what the commit gives', () => {
    const doc = boundRect();
    const g = grip(doc, 'b', 'p2', [65, 0]);
    for (const p of g.preview) {
      const committed = g.doc.entities.find((e) => e.id === p.id) as Line;
      const pl = p as Line;
      expect(Math.abs(pl.p1.x - committed.p1.x) + Math.abs(pl.p1.y - committed.p1.y)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(pl.p2.x - committed.p2.x) + Math.abs(pl.p2.y - committed.p2.y)).toBeLessThanOrEqual(1e-5);
    }
  });
});

describe('broad: every rule kind, locked layers, variables, 300 rectangles, drawings without rules (B1–B5)', () => {
  it('B2 a locked edge never moves; an impossible move gives the nearest result and a note', () => {
    let doc = boundRect({ layers: { l: 'LOCKED' } });
    doc = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }] };
    const r = run(doc, 'MOVE', { selected: ['b'], clicks: [[0, 0], [5, 0]] });
    expect(line(r.doc, 'l').p2).toEqual({ x: 0, y: 0 });
    expect(holds(r.doc)).toBe(true);
    expect(r.logs.join(' ')).toMatch(NOTE);
    // A move the locked edge allows (the right side, without the length rule) lands exactly; the locked edge stays.
    let free = boundRect({ length: false, layers: { l: 'LOCKED' } });
    free = { ...free, layers: [...free.layers, { ...free.layers[0], name: 'LOCKED', locked: true }] };
    const wide = run(free, 'MOVE', { selected: ['r'], clicks: [[0, 0], [5, 0]] });
    expectRectAt(wide.doc, 0, 0, 65, 40);
    expect(line(wide.doc, 'l')).toBe(line(free, 'l'));
    expect(holds(wide.doc)).toBe(true);
    expect(wide.logs.join(' ')).not.toMatch(NOTE);
  });

  it('B3 length = variable W and height = formula W/2: MOVE lands exactly, changing W resizes exactly', () => {
    const parameters = [{ name: 'W', expression: '60', value: 60 }];
    let doc = boundRect({ length: 'W', parameters });
    doc = run(doc, 'DCDISTANCE', { clicks: [[60, 20]], inputs: ['W/2'] }).doc;
    expect(holds(doc)).toBe(true);
    expectRectAt(doc, 0, 0, 60, 30);
    const r = run(doc, 'MOVE', { selected: ['b'], clicks: [[0, 0], [5, 0]] });
    expectRectAt(r.doc, 5, 0, 60, 30);
    const next = { ...r.doc, parameters: [{ name: 'W', expression: '80', value: 80 }] };
    const c = commit(r.doc, next);
    const b = line(c.doc, 'b');
    const rr = line(c.doc, 'r');
    expect(Math.abs(Math.hypot(b.p2.x - b.p1.x, b.p2.y - b.p1.y) - 80)).toBeLessThanOrEqual(NEAR);
    expect(Math.abs(Math.hypot(rr.p2.x - rr.p1.x, rr.p2.y - rr.p1.y) - 40)).toBeLessThanOrEqual(NEAR);
    expect(holds(c.doc)).toBe(true);
  });

  it('B4 300 bound rectangles: MOVE of one edge moves its rectangle exactly and leaves the 299 others', () => {
    const one = boundRect();
    const entities: CadEntity[] = [];
    const constraints: ParametricConstraint[] = [];
    for (let k = 0; k < 300; k++) {
      const dx = (k % 20) * 100, dy = Math.floor(k / 20) * 100;
      const id = (s: string) => `${s}${k}`;
      for (const e of one.entities) {
        const l = e as Line;
        entities.push({ ...l, id: id(l.id), p1: { x: l.p1.x + dx, y: l.p1.y + dy }, p2: { x: l.p2.x + dx, y: l.p2.y + dy } });
      }
      for (const c of one.constraints!) constraints.push({ ...c, id: id(c.id), entityIds: c.entityIds.map(id) });
    }
    const doc: CadDocument = { ...one, entities, constraints };
    const r = run(doc, 'MOVE', { selected: ['b150'], clicks: [[0, 0], [5, 0]] });
    const ox = (150 % 20) * 100, oy = Math.floor(150 / 20) * 100;
    for (const s of IDS) {
      const e = line(r.doc, `${s}150`);
      const o = line(doc, `${s}150`);
      expect(Math.abs(e.p1.x - o.p1.x - 5) + Math.abs(e.p1.y - o.p1.y) + Math.abs(e.p2.x - o.p2.x - 5) + Math.abs(e.p2.y - o.p2.y)).toBeLessThanOrEqual(4 * NEAR);
    }
    expect(Math.abs(line(r.doc, 'b150').p1.x - ox - 5) + Math.abs(line(r.doc, 'b150').p1.y - oy)).toBeLessThanOrEqual(NEAR);
    const untouched = r.doc.entities.filter((e) => !e.id.endsWith('150') || e.id.length > 4);
    for (const e of untouched) if (!/^[brtl]150$/.test(e.id)) expect(e).toBe(doc.entities.find((x) => x.id === e.id));
  });

  it('B5 a drawing without rules, and an object without rules in a bound drawing, are only moved', () => {
    const plain = createBlankDocument();
    plain.entities = [L('a', [0, 0], [10, 0])];
    const r = run(plain, 'MOVE', { selected: ['a'], clicks: [[0, 0], [3, 4]] });
    expect(line(r.doc, 'a').p1).toEqual({ x: 3, y: 4 });
    expect(r.logs.join(' ')).not.toMatch(NOTE);
    const mixed = { ...boundRect(), entities: [...boundRect().entities, L('free', [100, 0], [110, 0])] };
    const m = run(mixed, 'MOVE', { selected: ['free'], clicks: [[0, 0], [3, 4]] });
    expect(line(m.doc, 'free').p2).toEqual({ x: 113, y: 4 });
    for (const id of IDS) expect(line(m.doc, id)).toBe(line(mixed, id));
  });

  /** Small sketches, one per rule kind, each consistent before the edit. MOVE one object by (3, 2). */
  const kinds: Array<{ name: string; entities: CadEntity[]; rules: ParametricConstraint[]; move: string }> = [
    { name: 'horizontal', entities: [L('a', [0, 0], [10, 0])], rules: [rule('k', 'horizontal', ['a'])], move: 'a' },
    { name: 'vertical', entities: [L('a', [0, 0], [0, 10])], rules: [rule('k', 'vertical', ['a'])], move: 'a' },
    { name: 'coincident', entities: [L('a', [0, 0], [10, 0]), L('c', [10, 0], [10, 10])], rules: [rule('k', 'coincident', ['a', 'c'], { pointIndices: [1, 0] })], move: 'a' },
    { name: 'parallel', entities: [L('a', [0, 0], [10, 0]), L('c', [0, 5], [10, 5])], rules: [rule('k', 'parallel', ['a', 'c'])], move: 'a' },
    { name: 'perpendicular', entities: [L('a', [0, 0], [10, 0]), L('c', [20, 0], [20, 10])], rules: [rule('k', 'perpendicular', ['a', 'c'])], move: 'a' },
    { name: 'equal', entities: [L('a', [0, 0], [10, 0]), L('c', [0, 5], [10, 5])], rules: [rule('k', 'equal', ['a', 'c'])], move: 'a' },
    { name: 'concentric', entities: [C('a', [0, 0], 5), C('c', [0, 0], 3)], rules: [rule('k', 'concentric', ['a', 'c'])], move: 'a' },
    { name: 'tangent', entities: [C('a', [0, 5], 5), L('c', [-10, 0], [10, 0])], rules: [rule('k', 'tangent', ['a', 'c'])], move: 'a' },
    { name: 'collinear', entities: [L('a', [0, 0], [10, 0]), L('c', [20, 0], [30, 0])], rules: [rule('k', 'collinear', ['a', 'c'])], move: 'a' },
    { name: 'symmetric', entities: [L('a', [-10, 0], [-5, 5]), L('c', [10, 0], [5, 5]), L('ax', [0, -20], [0, 20])], rules: [rule('k', 'symmetric', ['a', 'c', 'ax'])], move: 'a' },
    { name: 'fix (point)', entities: [L('a', [0, 0], [10, 0]), L('c', [10, 0], [10, 10])], rules: [rule('k', 'coincident', ['a', 'c'], { pointIndices: [1, 0] }), rule('f', 'fix', ['c'], { pointIndices: [1], anchorPoints: [{ x: 10, y: 10 }] })], move: 'a' },
    { name: 'distance', entities: [L('a', [0, 0], [10, 0])], rules: [rule('k', 'distance', ['a'], { targetValue: 10, expression: '10' })], move: 'a' },
    { name: 'horizontalDist', entities: [L('a', [0, 0], [10, 3])], rules: [rule('k', 'horizontalDist', ['a'], { targetValue: 10, expression: '10' })], move: 'a' },
    { name: 'verticalDist', entities: [L('a', [0, 0], [3, 10])], rules: [rule('k', 'verticalDist', ['a'], { targetValue: 10, expression: '10' })], move: 'a' },
    { name: 'radius', entities: [C('a', [0, 0], 5)], rules: [rule('k', 'radius', ['a'], { targetValue: 5, expression: '5' })], move: 'a' },
    { name: 'diameter', entities: [C('a', [0, 0], 5)], rules: [rule('k', 'diameter', ['a'], { targetValue: 10, expression: '10' })], move: 'a' },
    { name: 'angle', entities: [L('a', [0, 0], [10, 0]), L('c', [0, 0], [0, 10])], rules: [rule('k', 'angle', ['a', 'c'], { targetValue: 90, expression: '90' })], move: 'a' },
  ];
  for (const k of kinds) {
    it(`B1 ${k.name}: the moved object lands exactly, or the rules are kept and the history says why`, () => {
      const doc: CadDocument = { ...createBlankDocument(), entities: k.entities, constraints: k.rules };
      expect(holds(doc), 'sketch must be consistent before the edit').toBe(true);
      const r = run(doc, 'MOVE', { selected: [k.move], clicks: [[0, 0], [3, 2]] });
      expect(holds(r.doc)).toBe(true);
      const before = doc.entities.find((e) => e.id === k.move)!;
      const after = r.doc.entities.find((e) => e.id === k.move)!;
      const at = (e: CadEntity) => (e.type === 'line' ? [e.p1, e.p2] : e.type === 'circle' ? [e.center] : []);
      const exact = at(before).every((p, i) => Math.abs(at(after)[i].x - p.x - 3) <= NEAR && Math.abs(at(after)[i].y - p.y - 2) <= NEAR);
      if (!exact) expect(r.logs.join(' '), 'a missed move needs a note').toMatch(NOTE);
      else expect(r.logs.join(' ')).not.toMatch(NOTE);
    });
  }
});
