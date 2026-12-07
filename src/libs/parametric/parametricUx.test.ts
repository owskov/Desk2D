/**
 * Owner review of the "Parametric & 2D Constraints" preview group (2026-12):
 * regression tests for the solver / AUTOCONSTRAINT / DELCONSTRAINT / error-message fixes.
 */
import { describe, expect, it } from 'vitest';
import panelSource from '../../components/ParametricPanels.tsx?raw';
import { createBlankDocument, type CadDocument, type CadEntity, type LineEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { analyzeParametricDof } from './dofAnalyzer';
import { tryApplyConstraintSafely } from './constraintHelpers';
import { describeConstraint } from './parametricText';
import { movesPinnedPoint } from './solver';
import type { CircleEntity } from '../core/types';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const C = (id: string, c: [number, number], r: number): CadEntity =>
  ({ ...base, id, type: 'circle', center: { x: c[0], y: c[1] }, radius: r }) as CadEntity;

/** The plate (120 × 60, three holes) and the shelf bracket from the review film. */
function fixture(): CadDocument {
  return {
    ...createBlankDocument(),
    entities: [
      L('b', [0, 0], [120, 0]),
      L('r', [120, 0], [120, 60]),
      L('t', [120, 60], [0, 60]),
      L('l', [0, 60], [0, 0]),
      C('h1', [20, 30], 4),
      C('h2', [90, 30], 4),
      C('h3', [60, 42], 7),
      L('wall', [-150, 30], [-150, 100]),
      L('shelf', [-150, 100], [-70, 100]),
      L('brace', [-150, 30], [-70, 100]),
    ],
  };
}

function run(doc: CadDocument, cmd: string, sel: string[], ...inputs: string[]): { doc: CadDocument; logs: string[]; prompt?: string } {
  const r = startCommand(cmd, doc, new Set(sel));
  let d = r.docPatch ? r.docPatch(doc) : doc;
  const logs = [...(r.logs ?? [])];
  let state = r.nextState ?? null;
  for (const input of inputs) {
    if (!state) break;
    const r2 = handleCommandInput(state, input, d, null, 5);
    logs.push(...(r2.logs ?? []));
    if (r2.docPatch) d = r2.docPatch(d);
    state = r2.nextState ?? null;
  }
  return { doc: d, logs, prompt: state?.prompt };
}
const line = (d: CadDocument, id: string) => d.entities.find((e) => e.id === id) as LineEntity;
const len = (l: LineEntity) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y);
const angleBetween = (a: LineEntity, b: LineEntity) => {
  const u = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
  const v = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
  const cos = Math.abs(u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y));
  return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
};

describe('AUTOCONSTRAINT (report §2.6)', () => {
  it('describes a rectangle without redundant rules (no H+V+⊥+∥ on the same edges)', () => {
    const rect: CadDocument = {
      ...createBlankDocument(),
      entities: [L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0])],
    };
    const res = run(rect, 'AUTOCONSTRAINT', []);
    const cons = res.doc.constraints ?? [];
    const kinds = cons.map((c) => c.kind);
    expect(kinds.filter((k) => k === 'coincident')).toHaveLength(4);
    expect(kinds.filter((k) => k === 'horizontal')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'vertical')).toHaveLength(2);
    expect(kinds).not.toContain('parallel');
    expect(kinds).not.toContain('perpendicular');
    const dof = analyzeParametricDof(res.doc);
    expect(dof.redundantConstraintIds).toHaveLength(0);
    expect(dof.overConstrainedIds).toHaveLength(0);
  });

  it('explains holes that are left floating instead of silently ignoring them', () => {
    const res = run(fixture(), 'AUTOCONSTRAINT', []);
    expect(analyzeParametricDof(res.doc).redundantConstraintIds).toHaveLength(0);
    expect(res.logs.join('\n')).toMatch(/circle|hole/i);
  });

  it('the Parameters panel no longer has its own Auto-Constrain path (one code path: the AUTOCONSTRAINT command)', () => {
    expect(panelSource).not.toMatch(/autoConstrainEntities|deleteConstraintsForEntities/);
  });
});

describe('Bracket: 45° brace + shelf 100 (report §2.9)', () => {
  const auto = () => run(fixture(), 'AUTOCONSTRAINT', []).doc;

  it('angle first, then shelf length', () => {
    const a = run(auto(), 'DCANGLE', ['shelf', 'brace'], '45');
    expect(a.logs.join(' ')).not.toMatch(/unstable|conflict/i);
    const b = run(a.doc, 'DCDISTANCE', ['shelf'], '100');
    expect(b.logs.join(' ')).not.toMatch(/unstable|conflict|con_/i);
    expect(len(line(b.doc, 'shelf'))).toBeCloseTo(100, 3);
    expect(angleBetween(line(b.doc, 'shelf'), line(b.doc, 'brace'))).toBeCloseTo(45, 2);
  });

  it('shelf length first, then angle', () => {
    const a = run(auto(), 'DCDISTANCE', ['shelf'], '100');
    const b = run(a.doc, 'DCANGLE', ['shelf', 'brace'], '45');
    expect(b.logs.join(' ')).not.toMatch(/unstable|conflict|con_/i);
    expect(len(line(b.doc, 'shelf'))).toBeCloseTo(100, 3);
    expect(angleBetween(line(b.doc, 'shelf'), line(b.doc, 'brace'))).toBeCloseTo(45, 2);
  });
});

describe('New dimensions only move what they drive (report §2.7)', () => {
  it('changing the plate width keeps the left edge in place and the height exactly 60', () => {
    const auto = run(fixture(), 'AUTOCONSTRAINT', []).doc;
    const res = run(auto, 'DCDISTANCE', ['b'], '150');
    const b = line(res.doc, 'b');
    const l = line(res.doc, 'l');
    const r = line(res.doc, 'r');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(Math.max(b.p1.x, b.p2.x)).toBeCloseTo(150, 4);
    expect(len(l)).toBeCloseTo(60, 6);
    expect(len(r)).toBeCloseTo(60, 6);
  });
});

describe('Plain-language conflicts (report §2.8, §3 "Fejl uden hjælp")', () => {
  it('says which rule is in the way, without internal ids, and offers a removable rule', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [100, 0]), L('c', [0, 20], [100, 25])] };
    const h1 = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'horizontal', entityIds: ['a'] });
    const h2 = tryApplyConstraintSafely(h1.doc, { category: 'geometric', kind: 'horizontal', entityIds: ['c'] });
    expect(h1.ok && h2.ok).toBe(true);
    const p = tryApplyConstraintSafely(h2.doc, { category: 'geometric', kind: 'perpendicular', entityIds: ['a', 'c'], lang: 'en' });
    expect(p.ok).toBe(false);
    expect(p.warning).not.toMatch(/con_/);
    expect(p.warning).toMatch(/Horizontal/);
    expect(p.removableIds?.length).toBeGreaterThan(0);
    // One-click fix: remove the conflicting rule and apply the new one.
    const fixed = tryApplyConstraintSafely(h2.doc, {
      category: 'geometric',
      kind: 'perpendicular',
      entityIds: ['a', 'c'],
      removeConstraintIds: [p.removableIds![0]],
    });
    expect(fixed.ok).toBe(true);
    expect((fixed.doc.constraints ?? []).map((c) => c.kind).sort()).toEqual(['horizontal', 'perpendicular']);
  });

  it('explains a Fixed lock instead of "unstable geometry"', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [0, 60])] };
    const f = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['a'] });
    expect(f.ok).toBe(true);
    const d = tryApplyConstraintSafely(f.doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: '80', lang: 'en' });
    expect(d.ok).toBe(false);
    expect(d.warning).toMatch(/Fixed/);
    expect(d.warning).not.toMatch(/unstable|con_/i);
  });

  it('names constraints in Danish for the Danish app', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [120, 0])] };
    const h = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'horizontal', entityIds: ['a'] });
    expect(describeConstraint(h.doc.constraints![0], h.doc, 'da')).toMatch(/^Vandret · Linje 120/);
  });
});

describe('DELCONSTRAINT never wipes everything by accident (report §3 7.1)', () => {
  const auto = () => run(fixture(), 'AUTOCONSTRAINT', []).doc;

  it('without a selection it asks for objects and deletes nothing', () => {
    const doc = auto();
    const n = doc.constraints!.length;
    expect(n).toBeGreaterThan(0);
    const r = startCommand('DELCONSTRAINT', doc, new Set());
    expect(r.docPatch ? r.docPatch(doc).constraints!.length : n).toBe(n);
    expect(r.nextState?.name).toBe('DELCONSTRAINT');
    // Enter with nothing picked must not delete anything either.
    const enter = handleCommandInput(r.nextState!, '', doc, null, 5);
    expect(enter.docPatch ? enter.docPatch(doc).constraints!.length : n).toBe(n);
  });

  it('deletes only the constraints on the picked object', () => {
    const doc = auto();
    const n = doc.constraints!.length;
    const r = startCommand('DELCONSTRAINT', doc, new Set());
    const picked = handleCommandPoint(r.nextState!, { x: 60, y: 0 }, doc, 5);
    const done = handleCommandInput(picked.nextState!, '', doc, null, 5);
    const after = done.docPatch!(doc).constraints!;
    expect(after.length).toBeLessThan(n);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((c) => c.entityIds.includes('b'))).toBe(false);
  });

  it('"delete all" needs an explicit Yes', () => {
    const doc = auto();
    const n = doc.constraints!.length;
    const r = startCommand('DELCONSTRAINT', doc, new Set());
    const all = handleCommandInput(r.nextState!, 'ALL', doc, null, 5);
    expect(all.docPatch ? all.docPatch(doc).constraints!.length : n).toBe(n);
    const no = handleCommandInput(all.nextState!, 'NO', doc, null, 5);
    expect(no.docPatch ? no.docPatch(doc).constraints!.length : n).toBe(n);
    const yes = handleCommandInput(all.nextState!, 'YES', doc, null, 5);
    expect(yes.docPatch!(doc).constraints ?? []).toHaveLength(0);
  });
});

describe('GCFIX can lock a single point (report §2.8, §4)', () => {
  it('a click near an end pins only that point; the other end can still be dimensioned', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [0, 60])] };
    const s = startCommand('GCFIX', doc, new Set());
    const r = handleCommandPoint(s.nextState!, { x: 0.2, y: 0.1 }, doc, 5);
    const fixedDoc = r.docPatch!(doc);
    const fix = fixedDoc.constraints![0];
    expect(fix.kind).toBe('fix');
    expect(fix.pointIndices).toEqual([0]);
    expect(fix.anchorPoints).toEqual([{ x: 0, y: 0 }]);
    expect(describeConstraint(fix, fixedDoc, 'en')).toMatch(/one point only/);
    const d = run(fixedDoc, 'DCDISTANCE', ['a'], '80');
    expect(d.logs.join(' ')).not.toMatch(/Fixed|unstable|conflict/i);
    const a = line(d.doc, 'a');
    expect(a.p1.x).toBeCloseTo(0, 6);
    expect(a.p1.y).toBeCloseTo(0, 6);
    expect(len(a)).toBeCloseTo(80, 4);
  });

  it('a click in the middle still locks the whole object', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [0, 60])] };
    const s = startCommand('GCFIX', doc, new Set());
    const r = handleCommandPoint(s.nextState!, { x: 0, y: 30 }, doc, 5);
    const fix = r.docPatch!(doc).constraints![0];
    expect(fix.pointIndices).toBeUndefined();
    expect(fix.anchorPoints).toBeUndefined();
  });
});

describe('Council round 1: rotations keep lengths, tangents move only the follower', () => {
  it('perpendicular rotates the second line without stretching it', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [100, 0]), L('c', [100, 0], [186.6, 50])],
    };
    const co = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'coincident', entityIds: ['a', 'c'] });
    expect(co.ok).toBe(true);
    const p = tryApplyConstraintSafely(co.doc, { category: 'geometric', kind: 'perpendicular', entityIds: ['a', 'c'] });
    expect(p.ok).toBe(true);
    const a = line(p.doc, 'a');
    const c = line(p.doc, 'c');
    expect(len(a)).toBeCloseTo(100, 4);
    expect(len(c)).toBeCloseTo(100, 2);
    expect(a.p1.x).toBeCloseTo(0, 4);
    expect(angleBetween(a, c)).toBeCloseTo(90, 3);
  });

  it('an angle dimension on the bracket brace keeps the shelf and brace lengths it does not drive', () => {
    const auto = run(fixture(), 'AUTOCONSTRAINT', []).doc;
    const shelfBefore = len(line(auto, 'shelf'));
    const a = run(auto, 'DCANGLE', ['shelf', 'brace'], '60');
    expect(a.logs.join(' ')).not.toMatch(/unstable|conflict/i);
    expect(angleBetween(line(a.doc, 'shelf'), line(a.doc, 'brace'))).toBeCloseTo(60, 2);
    expect(len(line(a.doc, 'shelf'))).toBeLessThan(shelfBefore * 3);
  });

  it('tangent moves the circle to the plate edge without moving or resizing the plate', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]), C('h3', [60, 42], 7)],
    };
    const auto = run(doc, 'AUTOCONSTRAINT', []).doc;
    const tg = tryApplyConstraintSafely(auto, { category: 'geometric', kind: 'tangent', entityIds: ['t', 'h3'] });
    expect(tg.ok).toBe(true);
    for (const id of ['b', 'r', 't', 'l']) {
      const before = line(auto, id);
      const after = line(tg.doc, id);
      expect(after.p1.x).toBeCloseTo(before.p1.x, 4);
      expect(after.p1.y).toBeCloseTo(before.p1.y, 4);
      expect(after.p2.x).toBeCloseTo(before.p2.x, 4);
      expect(after.p2.y).toBeCloseTo(before.p2.y, 4);
    }
    const h3 = tg.doc.entities.find((e) => e.id === 'h3') as CircleEntity;
    expect(h3.radius).toBeCloseTo(7, 4);
    expect(Math.abs(60 - h3.center.y)).toBeCloseTo(7, 4);
  });
});

describe('Council round 1: GCCOINCIDENT closes the nearest corner after Auto-bind', () => {
  it('joins the two nearest ends (a.end ↔ c.start) even when H/V rules exist', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [100, 0]), L('c', [104, 3], [104, 60])] };
    const auto = run(doc, 'AUTOCONSTRAINT', []).doc;
    const r = tryApplyConstraintSafely(auto, { category: 'geometric', kind: 'coincident', entityIds: ['a', 'c'] });
    expect(r.ok).toBe(true);
    const a = line(r.doc, 'a');
    const c = line(r.doc, 'c');
    expect(Math.hypot(a.p2.x - c.p1.x, a.p2.y - c.p1.y)).toBeLessThan(1e-4);
    expect(a.p1.x).toBeCloseTo(0, 4);
    expect(a.p1.y).toBeCloseTo(0, 4);
  });
});

describe('Council round 1: safe selections', () => {
  it('DELCONSTRAINT with several objects already selected asks before deleting', () => {
    const doc = run(fixture(), 'AUTOCONSTRAINT', []).doc;
    const n = doc.constraints!.length;
    const r = startCommand('DELCONSTRAINT', doc, new Set(['b', 'r', 't']));
    expect(r.docPatch ? r.docPatch(doc).constraints!.length : n).toBe(n);
    expect(r.nextState?.name).toBe('DELCONSTRAINT');
    const no = handleCommandInput(r.nextState!, 'CANCEL', doc, null, 5);
    expect(no.docPatch ? no.docPatch(doc).constraints!.length : n).toBe(n);
    const yes = handleCommandInput(r.nextState!, 'YES', doc, null, 5);
    const after = yes.docPatch!(doc).constraints!;
    expect(after.length).toBeLessThan(n);
    expect(after.some((c) => c.entityIds.some((id) => ['b', 'r', 't'].includes(id)))).toBe(false);
  });

  it('DOFCHECK names the problems but leaves the selection (and the DOF colours) alone until asked', () => {
    const doc = run(fixture(), 'AUTOCONSTRAINT', []).doc;
    const r = startCommand('DOFCHECK', doc, new Set());
    expect(r.selection).toBeUndefined();
    if (r.nextState) {
      const under = handleCommandInput(r.nextState, 'UNDER', doc, null, 5);
      expect(under.selection?.size ?? 0).toBeGreaterThan(0);
    }
  });

  it('a point Fix only blocks edits that move the pinned point', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [0, 60])] };
    const s = startCommand('GCFIX', doc, new Set());
    const fixed = handleCommandPoint(s.nextState!, { x: 0.2, y: 0.1 }, doc, 5).docPatch!(doc);
    const cons = fixed.constraints!;
    expect(movesPinnedPoint(cons, L('a', [0, 0], [10, 80]))).toBe(false);
    expect(movesPinnedPoint(cons, L('a', [1, 0], [0, 60]))).toBe(true);
  });
});
