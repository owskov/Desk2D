/**
 * gns-parametrisk-01: ROTATE, SCALE, ALIGN and MIRROR of a bound sketch. Before, the rules stayed as they were and the
 * re-solve after the commit pulled the objects back: a 60 × 40 rectangle rotated 30° came back unrotated as 60 × 64.64,
 * and a rectangle scaled 2× came back 60 × 80 — both without a word in the history. MIRROR with "erase source" dropped
 * every rule of the mirrored objects without saying so.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const line = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as Extract<CadEntity, { type: 'line' }>;
const len = (doc: CadDocument, id: string) => {
  const l = line(doc, id);
  return Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
};
const angle = (doc: CadDocument, id: string) => {
  const l = line(doc, id);
  return (Math.atan2(l.p2.y - l.p1.y, l.p2.x - l.p1.x) * 180) / Math.PI;
};
const IDS = ['b', 'r', 't', 'l'];

/** Run a command with selection, clicks and typed values; apply its patch and the commit's re-solve like the app. */
function run(doc: CadDocument, cmd: string, opts: { selected?: string[]; clicks?: Array<[number, number]>; inputs?: string[] } = {}) {
  const logs: string[] = [];
  let cur = doc;
  const apply = (r: ReturnType<typeof startCommand>) => {
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      const prev = cur;
      let next = r.docPatch(cur);
      if (!r.preSolved && (next.constraints?.length ?? 0) > 0) {
        const scope = computeSolveScope(prev, next);
        const solved = solveConstraintsSafe(next, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
        if (!solved.rolledBack) next = solved.doc;
      }
      cur = next;
    }
    return r.nextState ?? null;
  };
  let state = apply(startCommand(cmd, cur, new Set(opts.selected ?? [])));
  for (const [x, y] of opts.clicks ?? []) if (state) state = apply(handleCommandPoint(state, { x, y }, cur, 1));
  for (const v of opts.inputs ?? []) if (state) state = apply(handleCommandInput(state, v, cur, null, 1));
  return { doc: cur, logs };
}

/** 60 × 40 rectangle of four lines with Auto Constrain (4 joins, 2 Horizontal, 2 Vertical) and bottom length 60. */
function boundRect(value = '60', parameters?: CadDocument['parameters']): CadDocument {
  let doc = createBlankDocument();
  doc.entities = [L('b', [0, 0], [60, 0]), L('r', [60, 0], [60, 40]), L('t', [60, 40], [0, 40]), L('l', [0, 40], [0, 0])];
  if (parameters) doc = { ...doc, parameters };
  doc = run(doc, 'AUTOCONSTRAINT', { selected: IDS, inputs: [''] }).doc;
  doc = run(doc, 'DCDISTANCE', { clicks: [[30, 0]], inputs: [value] }).doc;
  expect(doc.constraints).toHaveLength(9);
  return doc;
}

describe('ROTATE / SCALE of bound objects (gns-parametrisk-01)', () => {
  it('ROTATE 30° keeps the rotated rectangle and removes the Horizontal / Vertical rules with a message', () => {
    const r = run(boundRect(), 'ROTATE', { selected: IDS, clicks: [[0, 0]], inputs: ['30'] });
    expect(angle(r.doc, 'b')).toBeCloseTo(30, 6);
    expect(len(r.doc, 'b')).toBeCloseTo(60, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(40, 6);
    expect(line(r.doc, 'b').p1.x).toBeCloseTo(0, 6);
    const kinds = (r.doc.constraints ?? []).map((c) => c.kind);
    expect(kinds.filter((k) => k === 'horizontal' || k === 'vertical')).toHaveLength(0);
    expect(kinds.filter((k) => k === 'coincident')).toHaveLength(4);
    expect(kinds).toContain('distance');
    expect(r.logs.join(' ')).toMatch(/4 Horizontal\/Vertical rule\(s\) no longer fit the turned objects and were removed/);
  });

  it('ROTATE 90° keeps every rule: Horizontal and Vertical change places', () => {
    const r = run(boundRect(), 'ROTATE', { selected: IDS, clicks: [[0, 0]], inputs: ['90'] });
    expect(angle(r.doc, 'b')).toBeCloseTo(90, 6);
    expect(len(r.doc, 'b')).toBeCloseTo(60, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(40, 6);
    const kindOf = (id: string) => (r.doc.constraints ?? []).find((c) => c.entityIds.length === 1 && c.entityIds[0] === id && c.category === 'geometric')?.kind;
    expect(kindOf('b')).toBe('vertical');
    expect(kindOf('r')).toBe('horizontal');
    expect(r.doc.constraints).toHaveLength(9);
    expect(r.logs.join(' ')).not.toMatch(/were removed/);
  });

  it('ROTATE 180° changes no rule', () => {
    const before = boundRect();
    const r = run(before, 'ROTATE', { selected: IDS, clicks: [[0, 0]], inputs: ['180'] });
    expect(r.doc.constraints).toEqual(before.constraints);
    expect(line(r.doc, 'b').p2.x).toBeCloseTo(-60, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(40, 6);
  });

  it('SCALE 2 gives 120 × 80 and the length becomes 120', () => {
    const r = run(boundRect(), 'SCALE', { selected: IDS, clicks: [[0, 0]], inputs: ['2'] });
    expect(len(r.doc, 'b')).toBeCloseTo(120, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(80, 6);
    expect(line(r.doc, 'b').p1.x).toBeCloseTo(0, 6);
    const dim = (r.doc.constraints ?? []).find((c) => c.kind === 'distance')!;
    expect(dim.expression).toBe('120');
    expect(dim.targetValue).toBe(120);
    expect(r.logs.join(' ')).toMatch(/1 dimension\(s\) on the scaled objects were multiplied by 2/);
  });

  it('SCALE keeps a variable link: W becomes (W)*0.5', () => {
    const r = run(boundRect('W', [{ name: 'W', expression: '60', value: 60 }]), 'SCALE', { selected: IDS, clicks: [[0, 0]], inputs: ['0.5'] });
    expect(len(r.doc, 'b')).toBeCloseTo(30, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(20, 6);
    expect((r.doc.constraints ?? []).find((c) => c.kind === 'distance')!.expression).toBe('(W)*0.5');
  });

  it('a rule that also binds an object that stayed in place is left to the normal re-solve', () => {
    // Only the bottom line is rotated: its Horizontal rule is removed, the joins pull the rest along as for MOVE.
    const r = run(boundRect(), 'ROTATE', { selected: ['b'], clicks: [[0, 0]], inputs: ['10'] });
    const kinds = (r.doc.constraints ?? []).map((c) => `${c.kind}:${c.entityIds.join('+')}`);
    expect(kinds).not.toContain('horizontal:b');
    expect(kinds).toContain('horizontal:t');
  });

  it('MIRROR with erase source keeps entity IDs and rules on the mirrored objects', () => {
    const before = boundRect();
    const r = run(before, 'MIRROR', { selected: IDS, clicks: [[-10, 0], [-10, 10]], inputs: ['Y'] });
    const keptIds = new Set(r.doc.entities.map((e) => e.id));
    expect(IDS.every((id) => keptIds.has(id))).toBe(true);
    expect(r.doc.constraints).toHaveLength(9);
    expect((r.doc.constraints ?? []).every((c) => c.entityIds.every((id) => keptIds.has(id)))).toBe(true);
    expect(r.logs.join(' ')).not.toMatch(/were removed/);
    // The mirrored objects are still driven: the length rule sits on the mirrored bottom edge (-20,0)-(-80,0).
    const dim = (r.doc.constraints ?? []).find((c) => c.kind === 'distance')!;
    const bottom = r.doc.entities.find((e) => e.id === dim.entityIds[0]) as Extract<CadEntity, { type: 'line' }>;
    expect(bottom.id).toBe('b');
    expect(Math.hypot(bottom.p2.x - bottom.p1.x, bottom.p2.y - bottom.p1.y)).toBeCloseTo(60, 6);
    expect(Math.min(bottom.p1.x, bottom.p2.x)).toBeCloseTo(-80, 6);
  });

  it('MIRROR about a 45° line turns Horizontal into Vertical', () => {
    const r = run(boundRect(), 'MIRROR', { selected: IDS, clicks: [[0, 0], [10, 10]], inputs: ['Y'] });
    const kinds = (r.doc.constraints ?? []).map((c) => c.kind).sort();
    expect(kinds.filter((k) => k === 'horizontal')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'vertical')).toHaveLength(2);
    expect(r.doc.constraints).toHaveLength(9);
    const newIds = new Set(r.doc.entities.map((e) => e.id));
    expect((r.doc.constraints ?? []).every((c) => c.entityIds.every((id) => newIds.has(id)))).toBe(true);
    // The mirrored bottom edge runs up the y axis: its rule is now Vertical.
    const dim = (r.doc.constraints ?? []).find((c) => c.kind === 'distance')!;
    expect((r.doc.constraints ?? []).find((c) => c.entityIds.length === 1 && c.entityIds[0] === dim.entityIds[0] && c.category === 'geometric')?.kind).toBe('vertical');
  });

  it('MIRROR names the rules it cannot keep (a join to an object that was not mirrored)', () => {
    const r = run(boundRect(), 'MIRROR', { selected: ['b'], clicks: [[-10, 0], [-10, 10]], inputs: ['Y'] });
    // Its Horizontal rule and its length still hold on 'b'; its two corner joins to lines that stayed cannot.
    expect(r.doc.entities.some((e) => e.id === 'b')).toBe(true);
    expect((r.doc.constraints ?? []).filter((c) => c.entityIds.includes('b')).map((c) => c.kind).sort()).toEqual(['distance', 'horizontal']);
    expect(r.logs.join(' ')).toMatch(/MIRROR: 2 rule\(s\) did not fit the mirrored objects and were removed/);
  });

  it('ALIGN with scale turns and resizes the rectangle and keeps it that way', () => {
    const d2 = { x: 120 * Math.cos(Math.PI / 6), y: 120 * Math.sin(Math.PI / 6) };
    const r = run(boundRect(), 'ALIGN', { selected: IDS, clicks: [[0, 0], [0, 0], [60, 0], [d2.x, d2.y]], inputs: ['Y'] });
    expect(angle(r.doc, 'b')).toBeCloseTo(30, 6);
    expect(len(r.doc, 'b')).toBeCloseTo(120, 6);
    expect(len(r.doc, 'r')).toBeCloseTo(80, 6);
    expect((r.doc.constraints ?? []).find((c) => c.kind === 'distance')!.targetValue).toBe(120);
    expect(r.logs.join(' ')).toMatch(/ALIGN: 4 Horizontal\/Vertical rule\(s\)/);
  });
});
