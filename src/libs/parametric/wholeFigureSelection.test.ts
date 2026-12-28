/**
 * A whole figure selected before a dimension or shape-rule tool (lodret-afstand-markering-01).
 *
 * A selected rectangle 160×80 and Vertical distance 100 used to bind the first edge (the bottom, dY = 0): the plate
 * became a triangle while the message said "set Vertical distance = 100". With a whole figure selected, Vertical
 * distance binds the height and Horizontal distance the width; when that is not clear, nothing is bound until the
 * user clicks an edge or two points. The other dimension and shape-rule tools never bind the first edge silently.
 */
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type PolylineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { solveConstraintsSafe } from './dofAnalyzer';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const P = (id: string, pts: Array<[number, number]>, closed = true): PolylineEntity =>
  ({ ...base, id, type: 'polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as PolylineEntity;
const docWith = (...ents: CadEntity[]): CadDocument => {
  const doc = createBlankDocument();
  doc.entities = ents;
  return doc;
};

/** A rectangle drawn with the real RECTANG command from (0,0) to (w,h), the way the user draws it. */
function rectang(w: number, h: number): CadDocument {
  let doc = createBlankDocument();
  let state = startCommand('RECTANG', doc, new Set()).nextState!;
  for (const pt of [{ x: 0, y: 0 }, { x: w, y: h }]) {
    const r = handleCommandPoint(state, pt, doc, 1);
    if (r.docPatch) doc = r.docPatch(doc);
    state = r.nextState!;
  }
  return doc;
}

interface Run {
  doc: CadDocument;
  logs: string[];
  /** Prompts in the order they were shown. */
  prompts: string[];
  state: ActiveCommandState | null;
  undoSteps: number;
}

/** Start `cmd` with `selected`, click `clicks`, then type `value` (undefined = do not type). Apply like the app. */
function run(doc: CadDocument, cmd: string, selected: string[], clicks: Point2D[], value?: string): Run {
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
  for (const pt of clicks) {
    if (!state) break;
    const r = handleCommandPoint(state, pt, out, 1);
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      out = r.docPatch(out);
      if (r.pushUndo) undoSteps++;
    }
    state = r.nextState ?? null;
    if (state) prompts.push(state.prompt);
  }
  if (state && value !== undefined) {
    const r = handleCommandInput(state, value, out, null, 1);
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      out = r.docPatch(out);
      if (r.pushUndo) undoSteps++;
    }
    state = r.nextState ?? null;
    if (state) prompts.push(state.prompt);
  }
  return { doc: out, logs, prompts, state, undoSteps };
}

const corners = (doc: CadDocument, id: string) => {
  const e = doc.entities.find((x) => x.id === id) as PolylineEntity;
  return e.vertices.map((v) => [Number(v.x.toFixed(6)) + 0, Number(v.y.toFixed(6)) + 0]);
};
const lineEnds = (doc: CadDocument) =>
  doc.entities.map((e) => (e.type === 'line' ? [e.id, [e.p1.x, e.p1.y].map((n) => Number(n.toFixed(6)) + 0), [e.p2.x, e.p2.y].map((n) => Number(n.toFixed(6)) + 0)] : e.id));

const skew = () => docWith(P('p', [[0, 0], [160, 0], [190, 80], [30, 80]]));
const twoRects = () => docWith(P('p', [[0, 0], [160, 0], [160, 80], [0, 80]]), P('q', [[200, 0], [260, 0], [260, 40], [200, 40]]));
const lineRect = () => docWith(L('b', [0, 0], [160, 0]), L('r', [160, 0], [160, 80]), L('t', [160, 80], [0, 80]), L('l', [0, 80], [0, 0]));
const lShape = () => docWith(P('p', [[0, 0], [160, 0], [160, 40], [60, 40], [60, 100], [0, 100]]));

describe('Vertical / Horizontal distance with a whole figure selected (K1)', () => {
  it('K1: a selected 160×80 rectangle, Vertical distance 100 → the height becomes 100 and the plate stays a rectangle', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    expect(corners(doc, id)).toEqual([[0, 0], [160, 0], [160, 80], [0, 80]]);
    const r = run(doc, 'DCVERT', [id], [], '100');
    expect(r.prompts[0]).toMatch(/<80\.00>/);
    expect(r.prompts[0]).toMatch(/height, left edge/);
    expect(corners(r.doc, id)).toEqual([[0, 0], [160, 0], [160, 100], [0, 100]]);
    expect(r.logs.join('\n')).toMatch(/DCVERT: set Vertical distance · height, left edge = 100 and solved/);
    expect(r.undoSteps).toBe(1);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'verticalDist')!;
    expect(c.entityIds).toEqual([id]);
    // The left edge, lower end first: the bottom stays where it is and the top moves up.
    expect(c.pointIndices).toEqual([0, 3]);
  });

  it('K1: a selected 160×100 rectangle suggests 100.00 (never 0.00) and accepts 100 without moving anything', () => {
    const doc = rectang(160, 100);
    const id = doc.entities[0].id;
    const r = run(doc, 'DCVERT', [id], [], '100');
    expect(r.prompts[0]).toMatch(/<100\.00>/);
    expect(r.prompts.join('\n')).not.toMatch(/<0\.00>/);
    expect(r.logs.join('\n')).not.toMatch(/cannot all be satisfied/);
    expect(corners(r.doc, id)).toEqual([[0, 0], [160, 0], [160, 100], [0, 100]]);
    expect((r.doc.constraints ?? []).some((x) => x.kind === 'verticalDist')).toBe(true);
  });

  it('Horizontal distance on the selected rectangle binds the width (bottom edge) and names it', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    const r = run(doc, 'DCHORIZ', [id], [], '100');
    expect(r.prompts[0]).toMatch(/<160\.00>/);
    expect(r.prompts[0]).toMatch(/width, bottom edge/);
    expect(corners(r.doc, id)).toEqual([[0, 0], [100, 0], [100, 80], [0, 80]]);
    expect(r.logs.join('\n')).toMatch(/DCHORIZ: set Horizontal distance · width, bottom edge = 100 and solved/);
  });

  it('a rectangle made of four selected lines: Vertical distance binds the left line and the four lines stay a 160×100 rectangle', () => {
    const r = run(lineRect(), 'DCVERT', ['b', 'r', 't', 'l'], [], '100');
    expect(r.prompts[0]).toMatch(/<80\.00>/);
    expect(r.prompts[0]).toMatch(/height, left edge/);
    expect(lineEnds(r.doc)).toEqual([
      ['b', [0, 0], [160, 0]],
      ['r', [160, 0], [160, 100]],
      ['t', [160, 100], [0, 100]],
      ['l', [0, 100], [0, 0]],
    ]);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'verticalDist')!;
    expect(c.entityIds).toEqual(['l']);
  });

  it.each([
    ['DCHORIZ', { x: 30, y: 100 }, [4, 5]],
    ['DCVERT', { x: 60, y: 70 }, [3, 4]],
  ] as const)('%s takes the clicked short side of an L even after whole-figure selection', (cmd, at, indices) => {
    for (const selected of [[], ['p']]) {
      const doc = lShape();
      const picked = run(doc, cmd, selected, [at]);
      expect(picked.state?.numbers).toEqual([60]);
      const applied = run(doc, cmd, selected, [at], '');
      expect(applied.undoSteps).toBe(1);
      expect(applied.doc.constraints).toContainEqual(expect.objectContaining({ pointIndices: indices, targetValue: 60 }));
      expect(corners(applied.doc, 'p')).toEqual(corners(doc, 'p'));
    }
  });

  it('an L-shape: the left edge spans the full height, so Vertical distance binds it', () => {
    const r = run(lShape(), 'DCVERT', ['p'], [], '120');
    expect(r.prompts[0]).toMatch(/<100\.00>/);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'verticalDist')!;
    expect(c.pointIndices).toEqual([0, 5]);
    const v = corners(r.doc, 'p');
    expect(v[0]).toEqual([0, 0]);
    expect(v[5][0]).toBeCloseTo(0, 6);
    expect(v[5][1]).toBeCloseTo(120, 6);
  });

  it('a skewed figure is not clear: nothing is bound until an edge is clicked, and the value then comes from that edge', () => {
    const doc = skew();
    const r = run(doc, 'DCVERT', ['p'], []);
    expect(r.state?.mode).toBe('PICK');
    expect(r.prompts[0]).toMatch(/does not show which/);
    expect(r.prompts[0]).not.toMatch(/<0\.00>/);
    expect(r.doc).toBe(doc);
    expect(r.doc.constraints ?? []).toEqual([]);
    // Then the user clicks the slanted left edge: its height (80) is suggested and 100 binds that edge.
    const picked = run(doc, 'DCVERT', ['p'], [{ x: 15, y: 40 }], '100');
    expect(picked.prompts[1]).toMatch(/<80\.00>/);
    const c = (picked.doc.constraints ?? []).find((x) => x.kind === 'verticalDist')!;
    expect(c.pointIndices).toEqual([3, 0]);
    const v = corners(picked.doc, 'p');
    expect(Math.abs(v[3][1] - v[0][1])).toBeCloseTo(100, 6);
  });

  it('two selected figures are not clear: nothing is bound, nothing moves', () => {
    const doc = twoRects();
    for (const cmd of ['DCVERT', 'DCHORIZ']) {
      const r = run(doc, cmd, ['p', 'q'], [], '100');
      expect(r.prompts[0]).toMatch(/does not show which/);
      expect(r.doc.constraints ?? []).toEqual([]);
      expect(corners(r.doc, 'p')).toEqual(corners(doc, 'p'));
      expect(corners(r.doc, 'q')).toEqual(corners(doc, 'q'));
    }
  });

  it('a clicked edge that lies across the direction never suggests 0.00: it asks for a second object instead', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    const r = run(doc, 'DCVERT', [], [{ x: 80, y: 0 }]);
    expect(r.state?.mode).toBe('PICK');
    expect(r.prompts.join('\n')).not.toMatch(/<0\.00>/);
    expect(r.prompts[1]).toMatch(/measures 0/);
    // Typing a value now does not bind the bottom edge.
    const typed = run(doc, 'DCVERT', [], [{ x: 80, y: 0 }], '100');
    expect(typed.doc.constraints ?? []).toEqual([]);
    expect(corners(typed.doc, id)).toEqual([[0, 0], [160, 0], [160, 80], [0, 80]]);
    // A single selected horizontal line also never suggests 0.00.
    const line = docWith(L('h', [0, 0], [100, 0]));
    const one = run(line, 'DCVERT', ['h'], []);
    expect(one.prompts.join('\n')).not.toMatch(/<0\.00>/);
    expect(one.state?.mode).toBe('PICK');
  });

  it('verb-first: no selection, Vertical distance, click the left edge, 100 → a 160×100 rectangle in one Undo step', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    const r = run(doc, 'DCVERT', [], [{ x: 0, y: 40 }], '100');
    expect(r.prompts[1]).toMatch(/<80\.00>/);
    // A clicked edge keeps its own order (the click path is unchanged): still a 160×100 rectangle.
    const v = corners(r.doc, id);
    expect(v[1][1]).toBeCloseTo(v[0][1], 6);
    expect(v[2][1]).toBeCloseTo(v[3][1], 6);
    expect(v[3][1] - v[0][1]).toBeCloseTo(100, 6);
    expect(v[1][0] - v[0][0]).toBeCloseTo(160, 6);
    expect(v[2][0]).toBeCloseTo(v[1][0], 6);
    expect(v[3][0]).toBeCloseTo(v[0][0], 6);
    expect(r.undoSteps).toBe(1);
  });

  it('the bound height is saved in .f2d, reopens unchanged and holds when solved again', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    const r = run(doc, 'DCVERT', [id], [], '100');
    const reopened = deserializeProject(serializeProject(r.doc));
    const c = (reopened.constraints ?? []).find((x) => x.kind === 'verticalDist')!;
    expect(c.entityIds).toEqual([id]);
    expect(c.pointIndices).toEqual([0, 3]);
    expect(c.targetValue).toBe(100);
    expect(corners(reopened, id)).toEqual([[0, 0], [160, 0], [160, 100], [0, 100]]);
    const again = solveConstraintsSafe(reopened);
    expect(again.rolledBack).toBe(false);
    expect(corners(again.doc, id)).toEqual([[0, 0], [160, 0], [160, 100], [0, 100]]);
  });
});

describe('the other dimension and shape-rule tools with the same selection never bind the first edge silently', () => {
  it('Distance and Angle on a selected rectangle ask for the edge(s); nothing is bound or moved', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    for (const [cmd, v] of [['DCDISTANCE', '100'], ['DCANGLE', '30']] as const) {
      const r = run(doc, cmd, [id], [], v);
      expect(r.prompts[0]).toMatch(/does not show which/);
      expect(r.doc.constraints ?? []).toEqual([]);
      expect(corners(r.doc, id)).toEqual([[0, 0], [160, 0], [160, 80], [0, 80]]);
    }
  });

  it('Radius and Diameter on a selected rectangle ask for a circle or arc and bind nothing', () => {
    const doc = rectang(160, 80);
    const id = doc.entities[0].id;
    for (const cmd of ['DCRADIUS', 'DCDIAMETER']) {
      const r = run(doc, cmd, [id], [], '100');
      expect(r.state?.mode).toBe('PICK');
      expect(r.doc.constraints ?? []).toEqual([]);
    }
  });

  it('Horizontal and Vertical on a selected figure ask for the edge; a single selected line is still made level at once', () => {
    for (const make of [skew, lShape]) {
      const doc = make();
      for (const cmd of ['GCHORIZONTAL', 'GCVERTICAL']) {
        const r = run(doc, cmd, ['p'], []);
        expect(r.prompts[0]).toMatch(/does not show which/);
        expect(r.doc.constraints ?? []).toEqual([]);
        expect(corners(r.doc, 'p')).toEqual(corners(doc, 'p'));
      }
    }
    const lines = lineRect();
    for (const cmd of ['GCHORIZONTAL', 'GCVERTICAL']) {
      const r = run(lines, cmd, ['b', 'r', 't', 'l'], []);
      expect(r.prompts[0]).toMatch(/does not show which/);
      expect(r.doc.constraints ?? []).toEqual([]);
      expect(lineEnds(r.doc)).toEqual(lineEnds(lines));
    }
    const one = run(docWith(L('a', [0, 0], [100, 3])), 'GCHORIZONTAL', ['a'], []);
    expect((one.doc.constraints ?? []).map((c) => c.kind)).toEqual(['horizontal']);
    expect(one.undoSteps).toBe(1);
  });

  it('Vertical on a selected skewed figure, then a click on the slanted edge, makes only that edge vertical', () => {
    const doc = skew();
    const r = run(doc, 'GCVERTICAL', ['p'], [{ x: 15, y: 40 }]);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'vertical')!;
    expect(c.pointIndices).toEqual([3, 0]);
    const v = corners(r.doc, 'p');
    expect(v[3][0]).toBeCloseTo(v[0][0], 6);
    expect((r.doc.constraints ?? []).filter((x) => x.kind === 'vertical')).toHaveLength(1);
  });

  it('Perpendicular, Parallel, Equal and Symmetric with two selected figures ask for edges and bind nothing', () => {
    const doc = twoRects();
    for (const cmd of ['GCPERPENDICULAR', 'GCPARALLEL', 'GCEQUAL', 'GCSYMMETRIC']) {
      const r = run(doc, cmd, ['p', 'q'], []);
      expect(r.state?.mode).toBe('PICK');
      expect(r.prompts[0]).toMatch(/does not show which/);
      expect(r.doc.constraints ?? []).toEqual([]);
      expect(corners(r.doc, 'p')).toEqual(corners(doc, 'p'));
      expect(corners(r.doc, 'q')).toEqual(corners(doc, 'q'));
    }
  });

  it('Parallel, Perpendicular and Equal can join two edges of the same selected figure by clicking them', () => {
    // Parallel: the slanted right edge of the skewed figure becomes parallel to its left edge... and stays a closed figure.
    const quad = () => docWith(P('p', [[0, 0], [160, 0], [190, 80], [20, 90]]));
    const par = run(quad(), 'GCPARALLEL', ['p'], [{ x: 10, y: 45 }, { x: 175, y: 40 }]);
    expect(par.logs.join('\n')).not.toMatch(/different object/);
    const cp = (par.doc.constraints ?? []).find((x) => x.kind === 'parallel')!;
    expect(cp.entityIds).toEqual(['p', 'p']);
    expect(cp.pointIndices).toEqual([3, 1]);
    const v = corners(par.doc, 'p');
    const cross = (v[0][0] - v[3][0]) * (v[2][1] - v[1][1]) - (v[0][1] - v[3][1]) * (v[2][0] - v[1][0]);
    expect(Math.abs(cross)).toBeLessThan(1e-6 * 100 * 100);
    expect(par.undoSteps).toBe(1);

    const perp = run(quad(), 'GCPERPENDICULAR', ['p'], [{ x: 80, y: 0 }, { x: 175, y: 40 }]);
    const cq = (perp.doc.constraints ?? []).find((x) => x.kind === 'perpendicular')!;
    expect(cq.entityIds).toEqual(['p', 'p']);
    const w = corners(perp.doc, 'p');
    const dot = (w[1][0] - w[0][0]) * (w[2][0] - w[1][0]) + (w[1][1] - w[0][1]) * (w[2][1] - w[1][1]);
    expect(Math.abs(dot)).toBeLessThan(1e-6 * 100 * 100);

    const eq = run(rectang(160, 80), 'GCEQUAL', [], [{ x: 80, y: 0 }, { x: 160, y: 40 }]);
    const ce = (eq.doc.constraints ?? []).find((x) => x.kind === 'equal')!;
    expect(ce.entityIds[0]).toBe(ce.entityIds[1]);
    const id = eq.doc.entities[0].id;
    const u = corners(eq.doc, id);
    expect(Math.hypot(u[1][0] - u[0][0], u[1][1] - u[0][1])).toBeCloseTo(Math.hypot(u[2][0] - u[1][0], u[2][1] - u[1][1]), 5);
    // Collinear: two edges of one open polyline (a step) end up on one line.
    const step = docWith(P('s', [[0, 0], [50, 0], [50, 10], [100, 10]], false));
    const col = run(step, 'GCCOLLINEAR', [], [{ x: 25, y: 0 }, { x: 75, y: 10 }]);
    const cc = (col.doc.constraints ?? []).find((x) => x.kind === 'collinear')!;
    expect(cc.entityIds).toEqual(['s', 's']);
    expect(cc.pointIndices).toEqual([0, 2]);
    const s = corners(col.doc, 's');
    for (const k of [2, 3]) expect(s[k][1]).toBeCloseTo(s[0][1] + ((s[1][1] - s[0][1]) * (s[k][0] - s[0][0])) / (s[1][0] - s[0][0]), 6);
    // The same edge twice is still refused.
    const same = run(rectang(160, 80), 'GCPARALLEL', [], [{ x: 80, y: 0 }, { x: 90, y: 0 }]);
    expect(same.logs.join('\n')).toMatch(/different/);
    expect(same.doc.constraints ?? []).toEqual([]);
  });
});
