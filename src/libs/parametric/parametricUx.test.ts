/**
 * Owner review of the "Parametric & 2D Constraints" preview group (2026-12):
 * regression tests for the solver / AUTOCONSTRAINT / DELCONSTRAINT / error-message fixes.
 */
import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import panelSource from '../../components/ParametricPanels.tsx?raw';
import { createBlankDocument, type CadDocument, type CadEntity, type LineEntity } from '../core/types';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { createConstrainPickCommandState, handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { analyzeParametricDof, solveConstraintsSafe, solveGripPreviewComponent } from './dofAnalyzer';
import { tryApplyConstraintSafely } from './constraintHelpers';
import { describeConstraint, dimensionTargetLabel } from './parametricText';
import { CONSTRAINT_SOLVE_TOLERANCE, movesPinnedPoint, solveConstraints } from './solver';
import { measureJoinedLineAngle } from './inference';
import { anchorsForConstraints } from './minimalSolver';
import type { CircleEntity, ParametricConstraint } from '../core/types';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const C = (id: string, c: [number, number], r: number): CadEntity =>
  ({ ...base, id, type: 'circle', center: { x: c[0], y: c[1] }, radius: r }) as CadEntity;

it('distinguishes a line length from the distance to a circle before applying a value', () => {
  const doc = createBlankDocument();
  const top = L('top', [0, 0], [75, 0]);
  const circle = C('hole', [0, -85], 10);
  doc.entities = [top, circle];
  const length = startCommand('DCDISTANCE', doc, new Set(['top'])).nextState!;
  expect(length.prompt).toContain('Length · line');
  expect(length.numbers).toEqual([75]);
  const distance = startCommand('DCDISTANCE', doc, new Set(['hole', 'top'])).nextState!;
  expect(distance.prompt).toContain('Distance · circle ↔ line');
  expect(distance.numbers).toEqual([85]);
  expect(dimensionTargetLabel('distance', [top], 'da')).toBe('Længde · linje');
  expect(dimensionTargetLabel('distance', [circle, top], 'da')).toBe('Afstand · cirkel ↔ linje');
  const picking = startCommand('DCDISTANCE', doc, new Set()).nextState!;
  const first = handleCommandPoint(picking, { x: 25, y: 0 }, doc, 1).nextState!;
  expect(first.prompt).toContain('Length · line');
  const second = handleCommandPoint(first, { x: 10, y: -85 }, doc, 1).nextState!;
  expect(second.prompt).toContain('Distance · line ↔ circle');
});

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

  it('DOFCHECK separates the fixed rectangle from a hole that can still move vertically and resize', () => {
    const edges = ['bottom', 'right', 'top', 'left'];
    const rect: CadDocument = {
      ...createBlankDocument(),
      entities: [
        L('bottom', [0, 0], [200, 0]), L('right', [200, 0], [200, 100]),
        L('top', [200, 100], [0, 100]), L('left', [0, 100], [0, 0]), C('hole', [20, 30], 5),
      ],
    };
    const auto = run(rect, 'AUTOCONSTRAINT', edges).doc;
    const doc: CadDocument = {
      ...auto,
      constraints: [
        ...(auto.constraints ?? []),
        { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['left'], pointIndices: [1], anchorPoints: [{ x: 0, y: 0 }] },
        { id: 'width', kind: 'distance', category: 'dimensional', entityIds: ['bottom'], targetValue: 200 },
        { id: 'height', kind: 'verticalDist', category: 'dimensional', entityIds: ['right'], targetValue: 100 },
        { id: 'hole-x', kind: 'horizontalDist', category: 'dimensional', entityIds: ['left', 'hole'], pointIndices: [0, 2], targetValue: 20 },
      ],
    };
    const dof = analyzeParametricDof(doc);
    expect([...dof.fullyConstrainedIds].sort()).toEqual([...edges].sort());
    expect(dof.underConstrainedIds).toEqual(['hole']);
    expect(dof.entities.hole.remainingDof).toBe(2);
    expect(dof.overConstrainedIds).toHaveLength(0);

    const extension: CadEntity = {
      ...base, id: 'spline', type: 'spline', closed: false,
      points: [{ x: 0, y: 100 }, { x: -20, y: 100 }, { x: -40, y: 90 }],
    };
    const mirror = C('mirror', [180, 30], 5);
    const cases: { entity: CadEntity; constraint: ParametricConstraint }[] = [
      { entity: mirror, constraint: { id: 'mirror-rule', category: 'geometric', kind: 'symmetric', entityIds: ['hole', mirror.id] } },
      { entity: extension, constraint: { id: 'smooth-rule', category: 'geometric', kind: 'smooth', entityIds: ['top', extension.id], pointIndices: [1, 0] } },
    ];
    for (const { entity, constraint } of cases) {
      const extended = { ...doc, entities: [...doc.entities, entity], constraints: [...doc.constraints!, constraint] };
      expect(solveConstraints(extended, 0).converged).toBe(true);
      const result = analyzeParametricDof(extended);
      expect(result.fullyConstrainedIds).toEqual(expect.arrayContaining(edges));
      expect(result.remainingForSelection(edges)).toBe(0);
      expect(result.remainingForSelection([entity.id, ...edges])).toBeNull();
    }
  });

  it('counts shared motion only once when selecting two joined lines', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [30, 0]), L('b', [30, 0], [50, 20])],
      constraints: [{ id: 'join', category: 'geometric', kind: 'coincident', entityIds: ['a', 'b'], pointIndices: [1, 0] }],
    };
    const dof = analyzeParametricDof(doc);
    expect(dof.remainingForSelection(['a'])).toBe(4);
    expect(dof.remainingForSelection(['a', 'b'])).toBe(6);
  });

  it('sets the 45-degree inside angle on a joined bracket drawn with a reversed brace', () => {
    const bracket: CadDocument = {
      ...createBlankDocument(),
      entities: [L('wall', [0, 0], [0, 70]), L('shelf', [0, 70], [80, 70]), L('brace', [80, 70], [0, 0])],
    };
    const auto = run(bracket, 'AUTOCONSTRAINT', []).doc;
    const measured = startCommand('DCANGLE', auto, new Set(['shelf', 'brace'])).nextState!.numbers![0];
    expect(measured).toBeCloseTo(41.1859, 3);
    const angled = run(auto, 'DCANGLE', ['shelf', 'brace'], '45').doc;
    expect(angled.constraints?.find((c) => c.kind === 'angle')).toMatchObject({ expression: '45' });
    const sized = run(angled, 'DCDISTANCE', ['shelf'], '100').doc;
    expect(len(line(sized, 'shelf'))).toBeCloseTo(100, 4);
    expect(measureJoinedLineAngle([line(sized, 'shelf'), line(sized, 'brace')])?.value).toBeCloseTo(45, 4);
    const reversed = run(sized, 'REVERSE', ['brace']).doc;
    expect(reversed.constraints?.find((c) => c.kind === 'angle')).toMatchObject({ expression: '45' });
    expect(analyzeParametricDof(reversed).conflictingConstraintIds).toEqual([]);
  });

  it.each([false, true])('locks the exact inside angle through a blank Builder pick (Auto-bind: %s)', (autoBind) => {
    const bracket: CadDocument = {
      ...createBlankDocument(),
      entities: [L('wall', [0, 0], [0, 70]), L('shelf', [0, 70], [80, 70]), L('brace', [80, 70], [0, 0])],
    };
    const doc = autoBind ? run(bracket, 'AUTOCONSTRAINT', []).doc : bracket;
    for (const points of [[{ x: 40, y: 70 }, { x: 40, y: 35 }], [{ x: 40, y: 35 }, { x: 40, y: 70 }]]) {
      const state = createConstrainPickCommandState({ category: 'dimensional', kind: 'angle' });
      const first = handleCommandPoint(state, points[0], doc, 2);
      const last = handleCommandPoint(first.nextState!, points[1], doc, 2);
      const done = last.docPatch ? last : handleCommandInput(last.nextState!, 'APPLY', doc, null, 2);
      expect(done.docPatch).toBeDefined();
      const solved = done.docPatch!(doc);
      const angle = solved.constraints?.find((c) => c.kind === 'angle');
      expect(angle?.angleReference).toBeDefined();
      expect(Number(angle?.expression)).toBeCloseTo(41.1859, 3);
      for (const id of ['wall', 'shelf', 'brace']) {
        const before = line(doc, id);
        const after = line(solved, id);
        expect(Math.hypot(after.p1.x - before.p1.x, after.p1.y - before.p1.y)).toBeCloseTo(0, 7);
        expect(Math.hypot(after.p2.x - before.p2.x, after.p2.y - before.p2.y)).toBeCloseTo(0, 7);
      }
    }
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

  it('REVERSE remaps every pinned vertex and still protects whole-object Fix', () => {
    const vertices = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }];
    const anchors = [vertices[0], vertices[1], vertices[3]];
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [
        { ...base, id: 'poly', type: 'polyline', vertices, closed: false },
        L('whole', [0, 20], [20, 20]),
      ],
      constraints: [
        { id: 'points', category: 'geometric', kind: 'fix', entityIds: ['poly'], pointIndices: [0, 1, 3], anchorPoints: anchors },
        { id: 'fixed', category: 'geometric', kind: 'fix', entityIds: ['whole'] },
      ],
    };
    const reversed = run(doc, 'REVERSE', ['poly', 'whole']).doc;
    expect(reversed.entities[0]).toMatchObject({ vertices: [...vertices].reverse() });
    expect(reversed.entities[1]).toBe(doc.entities[1]);
    expect(reversed.constraints?.[0]).toMatchObject({ pointIndices: [3, 2, 0], anchorPoints: anchors });
    expect(movesPinnedPoint(reversed.constraints ?? [], reversed.entities[0])).toBe(false);
  });

  it('REVERSE preserves a pin with a small pre-existing residual while a real displacement is blocked', () => {
    const entity = L('a', [5e-7, 0], [120, 0]);
    const constraints: ParametricConstraint[] = [
      { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['a'], pointIndices: [0], anchorPoints: [{ x: 0, y: 0 }] },
    ];
    const original = { ...createBlankDocument(), entities: [entity], constraints };
    const reversed = run(original, 'REVERSE', ['a']).doc;
    const previous = { entity, constraints };
    expect(movesPinnedPoint(reversed.constraints ?? [], reversed.entities[0], undefined, previous)).toBe(false);
    expect(movesPinnedPoint(reversed.constraints ?? [], L('a', [120, 0], [1, 0]), undefined, previous)).toBe(true);

    const preview = solveGripPreviewComponent(original, entity, L('a', [5e-7, 0], [150, 0]));
    expect(preview[0]).toMatchObject({ p2: { x: 150, y: 0 } });
    expect(solveGripPreviewComponent(original, entity, L('a', [1, 0], [120, 0]))).toEqual([entity]);
  });

  it('uses the verified solver tolerance for a 16000-unit dimension on a point-fixed plate', () => {
    const original: CadDocument = {
      ...createBlankDocument(),
      entities: [
        L('b', [0, 0], [12000, 0]), L('r', [12000, 0], [12000, 6000]),
        L('t', [12000, 6000], [0, 6000]), L('l', [0, 6000], [0, 0]),
      ],
    };
    const auto = run(original, 'AUTOCONSTRAINT', []).doc;
    const fix = startCommand('GCFIX', auto, new Set());
    const pinned = handleCommandPoint(fix.nextState!, { x: 0, y: 0 }, auto, 5).docPatch!(auto);
    const result = startCommand('DCDISTANCE', pinned, new Set(['b']));
    const applied = handleCommandInput(result.nextState!, '16000', pinned, null, 5);
    expect(applied.preSolved).toBe(true);
    const solved = applied.docPatch!(pinned);
    expect(len(line(solved, 'b'))).toBeCloseTo(16000, 5);
    expect(movesPinnedPoint(solved.constraints ?? [], line(solved, 'b'), CONSTRAINT_SOLVE_TOLERANCE)).toBe(false);
  });

  it('REVERSE preserves an omitted endpoint in a legacy distance rule', () => {
    const original: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [10, 0]), L('b', [14, 0], [24, 0])],
      constraints: [{ id: 'gap', kind: 'distance', category: 'dimensional', entityIds: ['a', 'b'], pointIndices: [1], targetValue: 4 }],
    };
    expect(solveConstraints(original, 0).converged).toBe(true);
    const reversed = run(original, 'REVERSE', ['b']).doc;
    expect(line(reversed, 'b').p1.x).toBe(24);
    expect(reversed.constraints?.[0].pointIndices).toEqual([1, 1]);
    expect(solveConstraints(reversed, 0).converged).toBe(true);
  });

  it.each([
    { closed: false, vertices: [[0, 0], [10, 0], [14, 0], [26, 0]], stored: [1], start: 1, end: 2 },
    { closed: true, vertices: [[0, 0], [10, 0], [10, 4], [0, 4]], stored: [3], start: 3, end: 0 },
    { closed: true, vertices: [[0, 0], [10, 0], [10, 4], [0, 4]], stored: [3, 4], start: 3, end: 0 },
  ])('REVERSE preserves a legacy polyline segment stored as $stored', ({ closed, vertices, stored, start, end }) => {
    const points = vertices.map(([x, y]) => ({ x, y }));
    const original = deserializeProject(serializeProject({
      ...createBlankDocument(),
      entities: [{ ...base, id: 'poly', type: 'polyline', vertices: points, closed }],
      constraints: [
        { id: 'length', kind: 'distance', category: 'dimensional', entityIds: ['poly'], pointIndices: stored, targetValue: 4 },
        { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['poly'], pointIndices: [end], anchorPoints: [points[end]] },
      ],
    }));
    expect(solveConstraints(original, 0).maxError).toBe(0);
    for (const command of ['REVERSE', 'PEDIT']) {
      const reversed = run(original, command, ['poly'], 'R').doc;
      expect(reversed.entities[0]).toMatchObject({ vertices: [...points].reverse() });
      expect(reversed.constraints?.[0].pointIndices).toEqual([3 - start, 3 - end]);
      expect(reversed.constraints?.[1]).toMatchObject({ pointIndices: [3 - end], anchorPoints: [points[end]] });
      expect(solveConstraints(reversed, 0).maxError).toBe(0);
      expect(solveConstraints(reversed).doc.entities).toEqual(reversed.entities);
    }
    const wholeFix: CadDocument = {
      ...original,
      constraints: [...original.constraints!, { id: 'whole', kind: 'fix', category: 'geometric', entityIds: ['poly'] }],
    };
    expect(run(wholeFix, 'PEDIT', ['poly'], 'Reverse').doc).toBe(wholeFix);
  });

  it.each([
    { stored: [1], kind: 'horizontalDist', start: [10, 0], end: [0, 0], axis: 'x' },
    { stored: [1, 1], kind: 'horizontalDist', start: [10, 0], end: [0, 0], axis: 'x' },
    { stored: [1], kind: 'verticalDist', start: [0, 10], end: [0, 0], axis: 'y' },
    { stored: [1, 1], kind: 'verticalDist', start: [0, 10], end: [0, 0], axis: 'y' },
  ] as const)('keeps the physical anchor when editing a legacy $kind stored as $stored', ({ stored, kind, start, end, axis }) => {
    let doc = deserializeProject(serializeProject({
      ...createBlankDocument(),
      entities: [L('line', [...start], [...end])],
      constraints: [
        { id: 'legacy', kind, category: 'dimensional', entityIds: ['line'], pointIndices: [...stored], targetValue: -10 },
      ],
    }));
    for (let turns = 0; turns < 3; turns++) {
      const updated = { ...doc.constraints![0], expression: '-12', targetValue: -12 };
      const solved = solveConstraintsSafe(
        { ...doc, constraints: [updated] },
        { scopeEntityIds: new Set(['line']), minimalChange: anchorsForConstraints([updated], doc.entities) },
      );
      expect(solved.rolledBack).toBe(false);
      const resized = line(solved.doc, 'line');
      expect(Math.min(resized.p1[axis], resized.p2[axis])).toBeCloseTo(-2, 7);
      expect(Math.max(resized.p1[axis], resized.p2[axis])).toBeCloseTo(10, 7);
      doc = deserializeProject(serializeProject(run(doc, 'REVERSE', ['line']).doc));
    }
  });

  it.each([{ stored: undefined }, { stored: [] }])('keeps the physical anchor of a DCDISTANCE stored with $stored indices', ({ stored }) => {
    const original = run({ ...createBlankDocument(), entities: [L('line', [10, 0], [0, 0])] }, 'DCDISTANCE', ['line'], '10').doc;
    expect(original.constraints?.[0].pointIndices).toBeUndefined();
    let doc = deserializeProject(serializeProject({
      ...original, constraints: original.constraints?.map((rule) => ({ ...rule, pointIndices: stored })),
    }));
    for (let turns = 0; turns < 3; turns++) {
      expect(doc.constraints?.[0].pointIndices).toEqual(turns === 0 ? stored : turns === 1 ? [1, 0] : [0, 1]);
      const updated = { ...doc.constraints![0], expression: '12', targetValue: 12 };
      const solved = solveConstraintsSafe(
        { ...doc, constraints: [updated] },
        { scopeEntityIds: new Set(['line']), minimalChange: anchorsForConstraints([updated], doc.entities) },
      );
      expect(solved.rolledBack).toBe(false);
      const resized = line(solved.doc, 'line');
      expect(Math.min(resized.p1.x, resized.p2.x)).toBeCloseTo(-2, 7);
      expect(Math.max(resized.p1.x, resized.p2.x)).toBeCloseTo(10, 7);
      doc = deserializeProject(serializeProject(run(doc, 'REVERSE', ['line']).doc));
    }
  });

  it.each([
    { kind: 'distance', cmd: 'DCDISTANCE', start: [10, 0], axis: 'x', value: 10 },
    { kind: 'horizontalDist', cmd: 'DCHORIZ', start: [10, 0], axis: 'x', value: -10 },
    { kind: 'verticalDist', cmd: 'DCVERT', start: [0, 10], axis: 'y', value: -10 },
  ] as const)('Builder updates the same $kind and reference after reversing a line', ({ kind, cmd, start, axis, value }) => {
    let doc = run({ ...createBlankDocument(), entities: [L('line', [...start], [0, 0])] }, cmd, ['line'], String(value)).doc;
    const originalId = doc.constraints![0].id;
    const spec = { category: 'dimensional', kind, entityIds: ['line'] } as const;
    for (let turns = 0; turns < 3; turns++) {
      doc = deserializeProject(serializeProject(doc));
      const keep = tryApplyConstraintSafely(doc, { ...spec, expression: '' });
      expect(keep.ok).toBe(true);
      expect(keep.doc.constraints?.map((rule) => rule.id)).toEqual([originalId]);
      expect(keep.doc.entities).toEqual(doc.entities);
      expect(keep.constraint?.targetValue).toBe(value);
      const state = createConstrainPickCommandState({ category: 'dimensional', kind });
      const picked = handleCommandPoint(state, { x: start[0] / 2, y: start[1] / 2 }, doc, 2);
      const applied = picked.docPatch ? picked : handleCommandInput(picked.nextState!, '', doc, null, 2);
      expect(applied.docPatch!(doc).constraints).toMatchObject([
        { id: originalId, targetValue: value, pointIndices: doc.constraints![0].pointIndices },
      ]);
      const result = tryApplyConstraintSafely(keep.doc, { ...spec, expression: String(Math.sign(value) * 12) });
      expect(result.ok).toBe(true);
      expect(result.doc.constraints?.map((rule) => rule.id)).toEqual([originalId]);
      expect(result.constraint?.pointIndices).toEqual(doc.constraints![0].pointIndices);
      const resized = line(result.doc, 'line');
      expect(Math.min(resized.p1[axis], resized.p2[axis])).toBeCloseTo(-2, 7);
      expect(Math.max(resized.p1[axis], resized.p2[axis])).toBeCloseTo(10, 7);
      doc = run(doc, 'REVERSE', ['line']).doc;
    }
  });

  it('Builder preserves a distance on a distinct polyline segment', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [{ ...base, id: 'poly', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 0 }], closed: false }],
      constraints: [{ id: 'other', kind: 'distance', category: 'dimensional', entityIds: ['poly'], pointIndices: [1, 2], targetValue: 5 }],
    };
    const result = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['poly'], expression: '10' });
    expect(result.ok).toBe(true);
    expect(result.doc.constraints).toHaveLength(2);
    expect(result.doc.constraints?.[0]).toEqual(doc.constraints?.[0]);
  });

  it.each([
    ['DCDISTANCE', '10'], ['DCHORIZ', '-10'],
  ])('keeps the %s chord badge visible on a reversed arc when its chord is out of view', async (command, value) => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    const original: CadDocument = {
      ...createBlankDocument(),
      entities: [{ ...base, id: 'arc', type: 'arc', center: { x: 5, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI }],
    };
    let doc = run(original, command, ['arc'], value).doc;
    const id = doc.constraints![0].id;
    const toScreen = (p: { x: number; y: number }) => ({ x: p.x * 200 - 400, y: 1100 - p.y * 200 });
    for (let turns = 0; turns < 3; turns++) {
      doc = deserializeProject(serializeProject(doc));
      const hits = layoutConstraintBadges(doc, toScreen, 200, undefined, { width: 1200, height: 700 });
      expect(hits).toHaveLength(1);
      expect(hits[0].constraint.id).toBe(id);
      expect(hits[0].anchorWorld.x).toBeCloseTo(5);
      expect(hits[0].anchorWorld.y).toBeCloseTo(5);
      doc = run(doc, 'REVERSE', ['arc']).doc;
    }
  });

  it('resolves new dimensions after reversing an edge with a signed offset on a closed sketch', () => {
    const rect: CadDocument = {
      ...createBlankDocument(),
      entities: [L('top', [10, 5], [0, 5]), L('bot', [0, 0], [10, 0]), L('left', [0, 0], [0, 5]), L('right', [10, 0], [10, 5])],
      constraints: [
        { id: 'top-h', kind: 'horizontal', category: 'geometric', entityIds: ['top'] },
        { id: 'bot-h', kind: 'horizontal', category: 'geometric', entityIds: ['bot'] },
        { id: 'left-v', kind: 'vertical', category: 'geometric', entityIds: ['left'] },
        { id: 'right-v', kind: 'vertical', category: 'geometric', entityIds: ['right'] },
        { id: 'tl', kind: 'coincident', category: 'geometric', entityIds: ['top', 'left'], pointIndices: [1, 1] },
        { id: 'tr', kind: 'coincident', category: 'geometric', entityIds: ['top', 'right'], pointIndices: [0, 1] },
        { id: 'bl', kind: 'coincident', category: 'geometric', entityIds: ['bot', 'left'], pointIndices: [0, 0] },
        { id: 'br', kind: 'coincident', category: 'geometric', entityIds: ['bot', 'right'], pointIndices: [1, 0] },
        { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['bot'], pointIndices: [0], anchorPoints: [{ x: 0, y: 0 }] },
      ],
    };
    const withWidth = run(rect, 'DCHORIZ', ['top'], '-10').doc;
    const reversed = run(withWidth, 'REVERSE', ['top']).doc;
    const width = reversed.constraints?.find((c) => c.kind === 'horizontalDist');
    expect(width?.pointIndices).toEqual([1, 0]);
    const taller = tryApplyConstraintSafely(reversed, { kind: 'distance', category: 'dimensional', entityIds: ['left'], expression: '8' });
    expect(taller.ok).toBe(true);
    expect(len(line(taller.doc, 'left'))).toBeCloseTo(8, 5);
    expect(len(line(taller.doc, 'right'))).toBeCloseTo(8, 5);

    const edited = { ...width!, expression: '-12', targetValue: -12 };
    const changed = solveConstraintsSafe(
      { ...reversed, constraints: reversed.constraints?.map((c) => c.id === edited.id ? edited : c) },
      { minimalChange: anchorsForConstraints([edited], reversed.entities) },
    );
    expect(changed.rolledBack).toBe(false);
    expect(len(line(changed.doc, 'bot'))).toBeCloseTo(12, 5);
    expect(len(line(changed.doc, 'left'))).toBeCloseTo(5, 5);
  });

  it('keeps the other leg in place when dimensioning an open sketch after reversing its signed edge', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('base', [10, 0], [0, 0]), L('right', [10, 0], [10, 5]), L('left', [0, 0], [0, 5])],
      constraints: [
        { id: 'h', kind: 'horizontal', category: 'geometric', entityIds: ['base'] },
        { id: 'lv', kind: 'vertical', category: 'geometric', entityIds: ['left'] },
        { id: 'rv', kind: 'vertical', category: 'geometric', entityIds: ['right'] },
        { id: 'bl', kind: 'coincident', category: 'geometric', entityIds: ['base', 'left'], pointIndices: [1, 0] },
        { id: 'br', kind: 'coincident', category: 'geometric', entityIds: ['base', 'right'], pointIndices: [0, 0] },
        { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['base'], pointIndices: [0], anchorPoints: [{ x: 10, y: 0 }] },
      ],
    };
    const withWidth = run(doc, 'DCHORIZ', ['base'], '-10').doc;
    const reversed = run(withWidth, 'REVERSE', ['base']).doc;
    expect(reversed.constraints?.find((c) => c.kind === 'horizontalDist')?.pointIndices).toEqual([1, 0]);
    const taller = tryApplyConstraintSafely(reversed, { kind: 'distance', category: 'dimensional', entityIds: ['right'], expression: '8' });
    expect(taller.ok).toBe(true);
    expect(len(line(taller.doc, 'right'))).toBeCloseTo(8, 5);
    expect(len(line(taller.doc, 'left'))).toBeCloseTo(5, 5);
  });

  it.each([
    { cmd: 'DCHORIZ', kind: 'horizontalDist', center: { x: 5, y: 0 }, startAngle: 0, endAngle: Math.PI },
    { cmd: 'DCVERT', kind: 'verticalDist', center: { x: 0, y: 5 }, startAngle: Math.PI / 2, endAngle: -Math.PI / 2 },
  ])('REVERSE preserves a single arc with a signed $kind', ({ cmd, kind, center, startAngle, endAngle }) => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [{ ...base, id: 'arc', type: 'arc', center, radius: 5, startAngle, endAngle }],
    };
    const constrained = run(doc, cmd, ['arc'], '-10').doc;
    expect(constrained.constraints?.find((c) => c.kind === kind)?.expression).toBe('-10');
    const reversed = deserializeProject(serializeProject(run(constrained, 'REVERSE', ['arc']).doc));
    expect(reversed.constraints?.find((c) => c.kind === kind)?.pointIndices).toEqual([1, 0]);
    expect(solveConstraints(reversed, 0).maxError).toBeCloseTo(0, 8);
    const solved = solveConstraintsSafe(reversed);
    expect(solved.rolledBack).toBe(false);
    expect(solved.doc.entities).toEqual(reversed.entities);
  });

  it.each([{ stored: [1] }, { stored: [1, 1] }])('REVERSE preserves a signed line distance stored as $stored', ({ stored }) => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('line', [10, 0], [0, 0])],
      constraints: [
        { id: 'distance', kind: 'horizontalDist', category: 'dimensional', entityIds: ['line'], pointIndices: stored, targetValue: -10 },
      ],
    };
    expect(solveConstraints(doc, 0).maxError).toBe(0);
    const reversed = run(doc, 'REVERSE', ['line']).doc;
    expect(reversed.constraints?.[0].pointIndices).toEqual([1, 0]);
    expect(solveConstraints(reversed, 0).maxError).toBe(0);
  });

  it.each([
    { kind: 'horizontalDist', targetValue: -16, vertices: [[0, 0], [10, 0], [10, 4], [26, 4]] },
    { kind: 'distance', targetValue: 16, vertices: [[0, 0], [10, 0], [14, 0], [26, 0]] },
  ] as const)('preserves the fallback point of a legacy polyline $kind when reversing and re-solving', ({ kind, targetValue, vertices }) => {
    const points = vertices.map(([x, y]) => ({ x, y }));
    const original = deserializeProject(serializeProject({
      ...createBlankDocument(),
      entities: [{ ...base, id: 'poly', type: 'polyline', vertices: points, closed: false }],
      constraints: [
        { id: 'length', kind, category: 'dimensional', entityIds: ['poly'], pointIndices: [3], targetValue },
        { id: 'pin', kind: 'fix', category: 'geometric', entityIds: ['poly'], pointIndices: [1], anchorPoints: [points[1]] },
      ],
    }));
    expect(solveConstraints(original, 0).maxError).toBe(0);
    for (const command of ['REVERSE', 'PEDIT']) {
      const reversed = run(original, command, ['poly'], 'R').doc;
      const reopened = deserializeProject(serializeProject(reversed));
      expect(reopened.entities[0]).toMatchObject({ vertices: [...points].reverse() });
      expect(reopened.constraints?.[0].pointIndices).toEqual([0, 2]);
      expect(reopened.constraints?.[1]).toMatchObject({ pointIndices: [2], anchorPoints: [points[1]] });
      expect(solveConstraints(reopened, 0).maxError).toBe(0);
      const solved = solveConstraintsSafe(reopened);
      expect(solved.rolledBack).toBe(false);
      expect(solved.doc.entities).toEqual(reopened.entities);
    }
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

describe('Council round 2', () => {
  const rectDoc = (): CadDocument => ({
    ...createBlankDocument(),
    entities: [L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0])],
  });

  it('a conflicting dimension suggests the other dimension, not tearing a corner open', () => {
    let doc = run(rectDoc(), 'AUTOCONSTRAINT', []).doc;
    doc = run(doc, 'DCDISTANCE', ['b'], '120').doc;
    doc = run(doc, 'DCDISTANCE', ['r'], '60').doc;
    const top = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['t'], expression: '100', lang: 'en' });
    expect(top.ok).toBe(false);
    const first = doc.constraints!.find((c) => c.id === top.removableIds![0])!;
    expect(first.kind).toBe('distance');
    expect(first.entityIds).toEqual(['b']);
  });

  it('a Builder dimension picked on the canvas without a typed value keeps what the object measures', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [C('hole', [50, 50], 4)] };
    const state = createConstrainPickCommandState({ category: 'dimensional', kind: 'diameter' });
    const picked = handleCommandPoint(state, { x: 54, y: 50 }, doc, 5);
    let d = picked.docPatch ? picked.docPatch(doc) : doc;
    let st = picked.nextState ?? null;
    if (st?.name === 'CONSTRAIN_PICK') {
      const applied = handleCommandInput(st, 'APPLY', d, null, 5);
      if (applied.docPatch) d = applied.docPatch(d);
      st = applied.nextState ?? null;
    }
    const hole = d.entities[0] as CircleEntity;
    expect(hole.radius).toBeCloseTo(4, 6);
    expect((d.constraints ?? []).find((c) => c.kind === 'diameter')?.expression).toBe('8');
  });

  it('switching units scales a point Fix anchor with the geometry', async () => {
    const { switchDocumentUnits } = await import('../core/v4BlockAndDataOps');
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [100, 20], [200, 20])] };
    const s = startCommand('GCFIX', doc, new Set());
    const fixed = handleCommandPoint(s.nextState!, { x: 100.2, y: 20.1 }, doc, 5).docPatch!(doc);
    const cm = switchDocumentUnits(fixed, 'cm', true).doc;
    const fix = cm.constraints!.find((c) => c.kind === 'fix')!;
    expect(fix.anchorPoints![0].x).toBeCloseTo(10, 6);
    expect(fix.anchorPoints![0].y).toBeCloseTo(2, 6);
    const d = run(cm, 'DCDISTANCE', ['a'], '12');
    const a = line(d.doc, 'a');
    expect(a.p1.x).toBeCloseTo(10, 6);
    expect(len(a)).toBeCloseTo(12, 4);
  });

  it('a dimension from a Fixed edge to a hole moves only the hole (minimal-change solve still runs)', () => {
    const doc0: CadDocument = { ...rectDoc(), entities: [...rectDoc().entities, C('h', [25, 30], 5)] };
    let doc = run(doc0, 'AUTOCONSTRAINT', []).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['l'] }).doc;
    const r = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'horizontalDist', entityIds: ['l', 'h'], expression: '20' });
    expect(r.ok).toBe(true);
    for (const id of ['b', 'r', 't', 'l']) expect(line(r.doc, id)).toEqual(line(doc, id));
    const h = r.doc.entities.find((e) => e.id === 'h') as CircleEntity;
    expect(h.center.x).toBeCloseTo(20, 4);
    expect(h.center.y).toBeCloseTo(30, 4);
    expect(h.radius).toBeCloseTo(5, 6);
  });

  it('overwriting a variable from the Builder keeps every sketch it drives anchored', () => {
    let doc: CadDocument = { ...rectDoc(), entities: [...rectDoc().entities, L('s', [300, 0], [380, 0])] };
    doc = run(doc, 'AUTOCONSTRAINT', []).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: '120', parameterName: 'width' }).doc;
    const r = tryApplyConstraintSafely(doc, {
      category: 'dimensional',
      kind: 'distance',
      entityIds: ['s'],
      expression: '150',
      parameterName: 'width',
      overwriteExistingParam: true,
    });
    expect(r.ok).toBe(true);
    const b = line(r.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(len(line(r.doc, 'l'))).toBeCloseTo(60, 4);
  });

  it('badges of nearby anchors never overlap', async () => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    let doc: CadDocument = { ...createBlankDocument(), entities: [C('c1', [0, 0], 10), C('c2', [13, 0], 10)] };
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: ['c1'], expression: '20' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: ['c2'], expression: '20' }).doc;
    const hits = layoutConstraintBadges(doc, (p) => ({ x: 400 + p.x * 2, y: 300 - p.y * 2 }), 2, undefined, { width: 800, height: 600 });
    expect(hits.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < hits.length; i++)
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i], b = hits[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
  });

  it('a variable driving both width and (via a formula) height can change: anchors that must move are softened', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    let doc: CadDocument = { ...rectDoc(), entities: [...rectDoc().entities, C('h', [25, 30], 5)] };
    doc = run(doc, 'AUTOCONSTRAINT', []).doc;
    const s = startCommand('GCFIX', doc, new Set());
    doc = handleCommandPoint(s.nextState!, { x: 0, y: 0.5 }, doc, 5).docPatch!(doc);
    doc = { ...doc, parameters: resolveParameters([{ name: 'bredde', expression: '150', value: 0 }, { name: 'hh', expression: 'bredde * 0.5', value: 0 }]).resolved };
    doc = run(doc, 'DCDISTANCE', ['b'], 'bredde').doc;
    doc = run(doc, 'DCVERT', ['r'], 'hh').doc;
    doc = run(doc, 'DCHORIZ', ['l', 'h'], '20').doc;
    const params = resolveParameters([{ name: 'bredde', expression: '200', value: 0 }, { name: 'hh', expression: 'bredde * 0.5', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'bredde' || c.expression === 'hh');
    const sol = solveConstraintsSafe({ ...doc, parameters: params }, { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) });
    expect(sol.rolledBack).toBe(false);
    expect(len(line(sol.doc, 'b'))).toBeCloseTo(200, 4);
    expect(len(line(sol.doc, 'r'))).toBeCloseTo(100, 4);
    expect(Math.min(line(sol.doc, 'b').p1.x, line(sol.doc, 'b').p2.x)).toBeCloseTo(0, 4);
    expect((sol.doc.entities.find((e) => e.id === 'h') as CircleEntity).center.x).toBeCloseTo(20, 4);
  });
});

describe('Council round 3: one-click fix from a badge value edit', () => {
  const setup = async () => {
    const { conflictResolveState } = await import('../../engine/v3Commands');
    const { explainConstraintFailure } = await import('./constraintHelpers');
    const { resolveParameters } = await import('./expressions');
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [L('a', [0, 0], [120, 0]), L('c', [0, 40], [120, 40])],
    };
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: 'width', parameterName: 'width' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'equal', entityIds: ['a', 'c'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['c'] }).doc;
    const dim = doc.constraints!.find((c) => c.kind === 'distance')!;
    expect(dim.parameterName).toBe('width');
    // The badge editor sends undefined to clear the old variable label; App stores it as null.
    const patch = { expression: '100', targetValue: 100, parameterName: null };
    const trial: CadDocument = { ...doc, constraints: doc.constraints!.map((c) => (c.id === dim.id ? { ...c, expression: '100', targetValue: 100, parameterName: undefined } : c)) };
    const explained = explainConstraintFailure(trial, [dim.id], 'en');
    expect(explained.removableIds.length).toBeGreaterThan(0);
    const state = conflictResolveState('Length', doc, { update: { id: dim.id, patch } }, explained.removableIds)!;
    return { doc, dim, state };
  };

  it('Remove & apply sets the new value and clears the old variable label', async () => {
    const { doc, dim, state } = await setup();
    const r = handleCommandInput(state, 'REMOVE', doc, null, 5);
    const after = r.docPatch!(doc);
    const d2 = after.constraints!.find((c) => c.id === dim.id)!;
    expect(d2.expression).toBe('100');
    expect(d2.parameterName).toBeUndefined();
    expect(len(line(after, 'a'))).toBeCloseTo(100, 4);
    expect(after.constraints!.length).toBe(doc.constraints!.length - 1);
  });

  it('a stale offer (constraints changed since) removes nothing', async () => {
    const { doc, state } = await setup();
    const changed: CadDocument = { ...doc, constraints: doc.constraints!.map((c) => (c.kind === 'distance' ? { ...c, expression: '130', targetValue: 130 } : c)) };
    const r = handleCommandInput(state, 'REMOVE', changed, null, 5);
    expect(r.docPatch).toBeUndefined();
    expect(r.nextState ?? null).toBeNull();
  });
});


describe('Council round 4: blank values, scoped remedies, precise variable delete, dense badges', () => {
  it.each(['distance', 'horizontalDist', 'angle'] as const)(
    'verb-first Builder %s: pick one line, Enter with a blank value keeps its size / angle',
    (kind) => {
      const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [120, 0])] };
      const state = createConstrainPickCommandState({ category: 'dimensional', kind });
      const picked = handleCommandPoint(state, { x: 60, y: 0 }, doc, 5);
      let d = picked.docPatch ? picked.docPatch(doc) : doc;
      const st = picked.nextState ?? null;
      expect(st?.name).toBe('CONSTRAIN_PICK');
      const applied = handleCommandInput(st!, '', d, null, 5);
      if (applied.docPatch) d = applied.docPatch(d);
      const a = line(d, 'a');
      expect(len(a)).toBeCloseTo(120, 6);
      expect(a.p2.y - a.p1.y).toBeCloseTo(0, 6);
      expect((d.constraints ?? []).some((c) => c.kind === kind)).toBe(true);
    },
  );

  it('a conflict retry reuses the measured value instead of a default', () => {
    // An old, unsatisfied 100 rule on the 120 line: locking the measured 120 must conflict with it.
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [120, 0])],
      constraints: [{ id: 'old', category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: '100', targetValue: 100 }],
    };
    const state = createConstrainPickCommandState({ category: 'dimensional', kind: 'horizontalDist' });
    const picked = handleCommandPoint(state, { x: 60, y: 0 }, doc, 5);
    let d = picked.docPatch ? picked.docPatch(doc) : doc;
    let st = picked.nextState!;
    if (st.name === 'CONSTRAIN_PICK') {
      const r = handleCommandInput(st, 'APPLY', d, null, 5);
      if (r.docPatch) d = r.docPatch(d);
      st = r.nextState!;
    }
    expect(st?.name).toBe('CONSTRAINT_RESOLVE');
    expect(JSON.parse(st.pendingText!).spec.expression).toBe('120');
    const fixed = handleCommandInput(st, 'REMOVE', d, null, 5);
    const after = fixed.docPatch!(d);
    expect(len(line(after, 'a'))).toBeCloseTo(120, 6);
    expect(after.constraints!.some((c) => c.id === 'old')).toBe(false);
  });

  /** A fixed Ø8 hole beside an independent 15 mm line whose old dimension (25) was never satisfied. */
  const remedyDoc = async (fixIndependent: boolean) => {
    const { explainConstraintFailure } = await import('./constraintHelpers');
    const { conflictResolveState } = await import('../../engine/v3Commands');
    let doc: CadDocument = { ...createBlankDocument(), entities: [C('hole', [0, 0], 4), L('z', [100, 0], [115, 0])] };
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: ['hole'], expression: '8' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['hole'] }).doc;
    doc = {
      ...doc,
      constraints: [
        ...doc.constraints!,
        { id: 'oldDim', category: 'dimensional', kind: 'distance', entityIds: ['z'], expression: '25', targetValue: 25 },
        ...(fixIndependent ? [{ id: 'zFix', category: 'geometric' as const, kind: 'fix' as const, entityIds: ['z'] }] : []),
      ],
    };
    const dim = doc.constraints!.find((c) => c.kind === 'diameter')!;
    const trial: CadDocument = { ...doc, constraints: doc.constraints!.map((c) => (c.id === dim.id ? { ...c, expression: '16', targetValue: 16 } : c)) };
    const explained = explainConstraintFailure(trial, [dim.id], 'en');
    const state = conflictResolveState('Diameter', doc, { update: { id: dim.id, patch: { expression: '16', targetValue: 16 } } }, explained.removableIds);
    return { doc, state };
  };

  it.each([false, true])('a badge remedy never moves or is blocked by an independent sketch (independent Fix: %s)', async (fixIndependent) => {
    const { doc, state } = await remedyDoc(fixIndependent);
    expect(state).not.toBeNull();
    const r = handleCommandInput(state!, 'REMOVE', doc, null, 5);
    expect(r.docPatch).toBeDefined();
    const after = r.docPatch!(doc);
    expect((after.entities.find((e) => e.id === 'hole') as CircleEntity).radius).toBeCloseTo(8, 4);
    expect(len(line(after, 'z'))).toBeCloseTo(15, 6);
  });

  it('a Builder dimension saved as a new variable ignores an unrelated conflicting sketch', () => {
    let doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [120, 0]), L('z', [300, 0], [315, 0])] };
    doc = {
      ...doc,
      constraints: [
        { id: 'zDim', category: 'dimensional', kind: 'distance', entityIds: ['z'], expression: '25', targetValue: 25 },
        { id: 'zFix', category: 'geometric', kind: 'fix', entityIds: ['z'] },
      ],
    };
    const r = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: '100', parameterName: 'nyt' });
    expect(r.ok).toBe(true);
    expect(len(line(r.doc, 'a'))).toBeCloseTo(100, 4);
    expect(len(line(r.doc, 'z'))).toBeCloseTo(15, 6);
  });

  describe('planVariableDelete', () => {
    const P = (name: string, expression: string) => ({ name, expression, value: 0 });
    it('substitutes the value inside formulas and keeps links to surviving variables', async () => {
      const { planVariableDelete } = await import('./variableDelete');
      const params = [P('width', '120'), P('h', '30'), P('half', 'width/2 + h')];
      const cons = [
        { id: 'd1', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['a'], expression: 'width', parameterName: 'width', targetValue: 120 },
        { id: 'd2', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['b'], expression: 'half', targetValue: 90 },
      ];
      const plan = planVariableDelete(params, cons, 'width');
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.parameters.map((p) => p.name)).toEqual(['h', 'half']);
      expect(plan.parameters.find((p) => p.name === 'half')!.expression).toBe('120/2 + h');
      const d1 = plan.constraints.find((c) => c.id === 'd1')!;
      expect(d1.expression).toBe('120');
      expect(d1.targetValue).toBe(120);
      expect(d1.parameterName).toBeUndefined();
      expect(plan.constraints.find((c) => c.id === 'd2')).toBe(cons[1]); // untouched: still follows "half"
    });
    it('wraps negative values and keeps full precision (1e-7 never becomes 0)', async () => {
      const { planVariableDelete } = await import('./variableDelete');
      const neg = planVariableDelete([P('off', '-5'), P('x', '10 - off')], [], 'off');
      expect(neg.ok && neg.parameters[0].expression).toBe('10 - (-5)');
      expect(neg.ok && neg.parameters[0].value).toBe(15);
      const tiny = planVariableDelete([P('step', '1e-7'), P('halfStep', 'step/2'), P('span', '1/halfStep')], [], 'step');
      expect(tiny.ok).toBe(true);
      expect(tiny.ok && tiny.parameters.find((p) => p.name === 'halfStep')!.expression).toBe('1e-7/2');
    });
    it('refuses a delete that would leave a dimension non-positive and changes nothing', async () => {
      const { planVariableDelete } = await import('./variableDelete');
      const cons = [{ id: 'd', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['a'], expression: 'w - 10', targetValue: 0 }];
      const plan = planVariableDelete([P('w', '10')], cons, 'w', 'da');
      expect(plan.ok).toBe(false);
      expect(!plan.ok && plan.error).toMatch(/blev ikke slettet/);
    });
  });

  it('a row of 24 holes gets collision-free badges inside the viewport; nothing is lost', async () => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    let doc: CadDocument = { ...createBlankDocument(), entities: Array.from({ length: 24 }, (_, i) => C(`c${i}`, [i * 12, 0], 4)) };
    for (let i = 0; i < 24; i++) {
      doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: [`c${i}`], expression: '8' }).doc;
    }
    const vp = { width: 800, height: 600 };
    const hits = layoutConstraintBadges(doc, (p) => ({ x: 40 + p.x * 2.5, y: 300 - p.y * 2.5 }), 2.5, undefined, vp);
    let overlaps = 0;
    for (let i = 0; i < hits.length; i++)
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i], b = hits[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps++;
      }
    expect(overlaps).toBe(0);
    for (const h of hits) {
      expect(h.x).toBeGreaterThanOrEqual(0);
      expect(h.y).toBeGreaterThanOrEqual(0);
      expect(h.x + h.w).toBeLessThanOrEqual(vp.width);
      expect(h.y + h.h).toBeLessThanOrEqual(vp.height);
    }
    const shown = new Set<string>();
    for (const h of hits) for (const id of h.overflowConstraintIds ?? [h.constraint.id]) shown.add(id);
    expect(shown.size).toBe(24);
  });
});

describe('Council round 4 (Sol): token-safe variables, exact measured values', () => {
  it('variable references use the formula tokenizer: 1.e-7 and sin(30) are not variables', async () => {
    const { exprUsesVariable, replaceVariable } = await import('./expressions');
    expect(exprUsesVariable('1.e-7+e', 'e')).toBe(true);
    expect(replaceVariable('1.e-7+e', 'e', '2')).toBe('1.e-7+2');
    expect(exprUsesVariable('1.e-7', 'e')).toBe(false);
    expect(exprUsesVariable('sin(30)', 'sin')).toBe(false);
    expect(replaceVariable('sin(30) + sin', 'sin', '5')).toBe('sin(30) + 5');
    expect(replaceVariable('width/2 + widthX', 'width', '120')).toBe('120/2 + widthX');
  });

  it('deleting e = 2 keeps 1.e-7+e at 2.0000001 (no regex rewrite of the number)', async () => {
    const { planVariableDelete } = await import('./variableDelete');
    const P = (name: string, expression: string) => ({ name, expression, value: 0 });
    const plan = planVariableDelete([P('e', '2'), P('x', '1.e-7+e')], [], 'e');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.parameters[0].expression).toBe('1.e-7+2');
    expect(plan.parameters[0].value).toBeCloseTo(2.0000001, 12);
  });

  it('a blank Builder value on a tiny hole keeps its exact size (never rounds to 0)', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [C('tiny', [0, 0], 2e-7)] };
    const r = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: ['tiny'] });
    expect(r.ok).toBe(true);
    const c = r.doc.constraints!.find((x) => x.kind === 'diameter')!;
    expect(Number(c.expression)).toBeCloseTo(4e-7, 18);
    expect((r.doc.entities[0] as CircleEntity).radius).toBeCloseTo(2e-7, 15);
  });

  it('the "Keep" chip of a DC command locks the exact measured size, not the display rounding', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [100.123456789, 0])] };
    const s = startCommand('DCDISTANCE', doc, new Set(['a']));
    const chip = s.nextState?.options?.[0];
    expect(chip).toBeDefined();
    expect(Number(chip!.keyword)).toBeCloseTo(100.123456789, 9);
  });
});

describe('Council round 4 (Sol): "+N" stays visible and never overlaps', () => {
  it.each([12, 6, 3])('24 holes at the top edge, spacing %s: every badge and pill on screen, no overlaps, all rules reachable', async (gap) => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    let doc: CadDocument = { ...createBlankDocument(), entities: Array.from({ length: 24 }, (_, i) => C(`c${i}`, [i * gap, 0], Math.min(4, gap / 2.2))) };
    for (let i = 0; i < 24; i++) {
      doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: [`c${i}`] }).doc;
    }
    const vp = { width: 800, height: 600 };
    const hits = layoutConstraintBadges(doc, (p) => ({ x: 40 + p.x * 2.5, y: 6 - p.y * 2.5 }), 2.5, undefined, vp);
    for (let i = 0; i < hits.length; i++)
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i], b = hits[j];
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
    for (const h of hits) {
      expect(h.x).toBeGreaterThanOrEqual(0);
      expect(h.y).toBeGreaterThanOrEqual(0);
      expect(h.x + h.w).toBeLessThanOrEqual(vp.width);
      expect(h.y + h.h).toBeLessThanOrEqual(vp.height);
    }
    const shown = new Set<string>();
    for (const h of hits) for (const id of h.overflowConstraintIds ?? [h.constraint.id]) shown.add(id);
    expect(shown.size).toBe(24);
  });
});

describe('Council round 4 (Neon): precise value errors, honest "+N" count', () => {
  it('a Builder value <= 0 is refused with "must be greater than 0" before any solving', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [120, 0])] };
    const r = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: '10 - 20', lang: 'en' });
    expect(r.ok).toBe(false);
    expect(r.warning).toMatch(/greater than 0/);
  });

  it('DCDISTANCE with an unknown variable names the problem and keeps the value prompt open', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [120, 0])] };
    const s = startCommand('DCDISTANCE', doc, new Set(['a']));
    const r = handleCommandInput(s.nextState!, 'brede', doc, null, 5);
    expect(r.docPatch).toBeUndefined();
    expect(r.nextState?.name).toBe('DCDISTANCE');
    expect((r.logs ?? []).join(' ')).toMatch(/brede/);
    const neg = handleCommandInput(s.nextState!, '5 - 9', doc, null, 5);
    expect(neg.docPatch).toBeUndefined();
    expect(neg.nextState?.name).toBe('DCDISTANCE');
  });

  it('"+N" counts unique hidden rules (a two-object rule folded at both anchors counts once)', async () => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    let doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [10, 0]), L('b', [0, 0.5], [10, 0.5])] };
    for (const k of ['horizontal', 'parallel', 'equal', 'collinear', 'fix'] as const) {
      const ids = k === 'horizontal' || k === 'fix' ? ['a'] : ['a', 'b'];
      doc = { ...doc, constraints: [...(doc.constraints ?? []), { id: `c-${k}`, category: 'geometric', kind: k, entityIds: ids }] };
    }
    const hits = layoutConstraintBadges(doc, (p) => ({ x: 300 + p.x * 4, y: 300 - p.y * 4 }), 4, undefined, { width: 800, height: 600 });
    for (const h of hits.filter((x) => x.overflowCount)) {
      expect(h.overflowCount).toBe(new Set(h.overflowConstraintIds).size);
      expect(h.text).toBe(`+${h.overflowCount}`);
    }
  });
});

describe('Council round 5', () => {
  it('a verb-first Builder pick saved as a variable is committed as already solved (no central full re-solve)', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [120, 0]), L('b', [300, 0], [315, 0])],
      constraints: [{ id: 'old', category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: '25', targetValue: 25 }],
    };
    const state = createConstrainPickCommandState({ category: 'dimensional', kind: 'distance', expression: '80', parameterName: 'bLen' });
    const picked = handleCommandPoint(state, { x: 60, y: 0 }, doc, 5);
    let r = picked;
    if (picked.nextState?.name === 'CONSTRAIN_PICK') r = handleCommandInput(picked.nextState, '', doc, null, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.preSolved).toBe(true);
    const after = r.docPatch!(doc);
    expect(len(line(after, 'a'))).toBeCloseTo(80, 4);
    expect(len(line(after, 'b'))).toBeCloseTo(15, 6);
    expect(after.parameters?.some((p) => p.name === 'bLen')).toBe(true);
  });

  it('horizontal / vertical distances are signed: -20 is accepted (Builder and DCHORIZ)', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [C('p', [0, 0], 2), C('q', [30, 0], 2)] };
    const r = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'horizontalDist', entityIds: ['p', 'q'], expression: '-20' });
    expect(r.ok).toBe(true);
    const qx = (r.doc.entities.find((e) => e.id === 'q') as CircleEntity).center.x - (r.doc.entities.find((e) => e.id === 'p') as CircleEntity).center.x;
    expect(qx).toBeCloseTo(-20, 4);
    const s = startCommand('DCHORIZ', doc, new Set(['p', 'q']));
    const d = handleCommandInput(s.nextState!, '-20', doc, null, 5);
    expect(d.docPatch).toBeDefined();
    // ... while a length must stay positive
    const bad = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'diameter', entityIds: ['p'], expression: '-20', lang: 'en' });
    expect(bad.ok).toBe(false);
  });

  it.each([960, 400])('"+N" pills at the left edge of a %s px view never cover another badge', async (w) => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    let doc: CadDocument = { ...createBlankDocument(), entities: [] };
    const ents: CadEntity[] = [];
    for (let i = 0; i < 12; i++) ents.push(L(`l${i}`, [-4, i * 1.2], [4, i * 1.2]));
    doc = { ...doc, entities: ents };
    const cons = [];
    for (let i = 0; i < 12; i++) {
      for (const k of ['horizontal', 'fix'] as const) cons.push({ id: `${k}${i}`, category: 'geometric' as const, kind: k, entityIds: [`l${i}`] });
      cons.push({ id: `d${i}`, category: 'dimensional' as const, kind: 'distance' as const, entityIds: [`l${i}`], expression: '8', targetValue: 8 });
      if (i > 0) cons.push({ id: `p${i}`, category: 'geometric' as const, kind: 'parallel' as const, entityIds: [`l${i - 1}`, `l${i}`] });
    }
    doc = { ...doc, constraints: cons };
    const vp = { width: w, height: 600 };
    // Midpoints sit 2 px left of the view: every anchor is just off-screen.
    const hits = layoutConstraintBadges(doc, (p) => ({ x: -2 + p.x * 3, y: 300 - p.y * 12 }), 3, undefined, vp);
    for (let i = 0; i < hits.length; i++)
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i], b = hits[j];
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
    for (const h of hits) {
      expect(h.x).toBeGreaterThanOrEqual(0);
      expect(h.x + h.w).toBeLessThanOrEqual(vp.width);
    }
  });
});

describe('Council round 6', () => {
  it('DELCONSTRAINT by picked objects (and ALL) commits without solving: nothing moves', () => {
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('a', [0, 0], [120, 0]), L('b', [0, 40], [15, 40])],
      constraints: [
        { id: 'par', category: 'geometric', kind: 'parallel', entityIds: ['a', 'b'] },
        { id: 'old', category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: '25', targetValue: 25 },
      ],
    };
    // One object preselected: deleted at once (no confirmation), committed without a solve.
    const r = startCommand('DELCONSTRAINT', doc, new Set(['a']));
    expect(r.docPatch).toBeDefined();
    expect(r.preSolved).toBe(true);
    const picked = { doc: r.docPatch!(doc) };
    expect(picked.doc.constraints!.some((c) => c.id === 'par')).toBe(false);
    expect(len(line(picked.doc, 'b'))).toBeCloseTo(15, 9);
    const all = startCommand('DELCONSTRAINT', doc, new Set());
    const allConfirm = handleCommandInput(all.nextState!, 'ALL', doc, null, 5);
    const allDone = handleCommandInput(allConfirm.nextState!, 'YES', doc, null, 5);
    expect(allDone.preSolved).toBe(true);
  });

  it('a Builder pick that finishes on the last click is committed as already solved', () => {
    const doc: CadDocument = { ...createBlankDocument(), entities: [C('hole', [50, 50], 4)] };
    const state = createConstrainPickCommandState({ category: 'dimensional', kind: 'diameter', expression: '10', parameterName: 'dia' });
    const r = handleCommandPoint(state, { x: 54, y: 50 }, doc, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.preSolved).toBe(true);
    expect((r.docPatch!(doc).entities[0] as CircleEntity).radius).toBeCloseTo(5, 6);
  });
});

describe('Council round 6 (Sol): a shared variable keeps the reference of each sketch', () => {
  it('width drives the plate and a separate symmetric sketch: the plate still grows to the right only', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        // separate sketch: two lines symmetric about an axis, one driven by width
        L('s1', [300, 0], [420, 0]), L('s2', [300, 40], [420, 40]), L('ax', [290, 20], [430, 20]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = run(doc, 'DCDISTANCE', ['b'], 'width').doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['s1', 's2', 'ax'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['s1'], expression: 'width' }).doc;
    expect(len(line(doc, 'b'))).toBeCloseTo(120, 4);
    const params = resolveParameters([{ name: 'width', expression: '150', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    expect(driven.length).toBe(2);
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    const b = line(sol.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(len(line(sol.doc, 's1'))).toBeCloseTo(150, 4);
  });
});

describe('Council round 6 (Sol): overwriting a variable names the dimension it would break', () => {
  it('a Builder overwrite that makes another driven length <= 0 is refused with that dimension, before any solve', () => {
    let doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]), L('s', [300, 0], [380, 0]), L('u', [300, 50], [400, 50])],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: '120', parameterName: 'width' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['u'], expression: 'width - 20' }).doc;
    expect(doc.constraints!.some((c) => c.expression === 'width - 20')).toBe(true);
    const before = JSON.stringify(doc);
    const r = tryApplyConstraintSafely(doc, {
      category: 'dimensional',
      kind: 'horizontalDist',
      entityIds: ['s'],
      expression: '10',
      parameterName: 'width',
      overwriteExistingParam: true,
      lang: 'en',
    });
    expect(r.ok).toBe(false);
    expect(r.warning).toMatch(/width - 20/);
    expect(r.warning).toMatch(/greater than 0/);
    expect(r.solveResult).toBeUndefined();
    expect(JSON.stringify(r.doc)).toBe(before);
  });
});

describe('Council round 6 (Sol): a crowded view never covers a badge with "+N"', () => {
  it.each([700, 2000])('%s rules in a 500x300 view: no overlaps, everything on screen, every rule reachable once', async (n) => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    const entities: CadEntity[] = [];
    const constraints: ParametricConstraint[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      const x = rnd() * 185, y = rnd() * 115;
      entities.push(L(`e${i}`, [x, y], [x + 4 + rnd() * 6, y]));
      constraints.push(
        i % 3 === 0
          ? { id: `k${i}`, category: 'dimensional', kind: 'distance', entityIds: [`e${i}`], expression: '5', targetValue: 5 }
          : { id: `k${i}`, category: 'geometric', kind: 'horizontal', entityIds: [`e${i}`] },
      );
    }
    const doc: CadDocument = { ...createBlankDocument(), entities, constraints };
    const vp = { width: 500, height: 300 };
    const hits = layoutConstraintBadges(doc, (p) => ({ x: p.x * 2.5, y: 300 - p.y * 2.5 }), 2.5, undefined, vp);
    for (let i = 0; i < hits.length; i++)
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i], b = hits[j];
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
    for (const h of hits) {
      expect(h.x).toBeGreaterThanOrEqual(0);
      expect(h.y).toBeGreaterThanOrEqual(0);
      expect(h.x + h.w).toBeLessThanOrEqual(vp.width);
      expect(h.y + h.h).toBeLessThanOrEqual(vp.height);
      if (h.overflowCount) expect(h.overflowCount).toBe(new Set(h.overflowConstraintIds).size);
    }
    const shown = new Set<string>();
    for (const h of hits) for (const id of h.overflowConstraintIds ?? [h.constraint.id]) shown.add(id);
    expect(shown.size).toBe(n);
  });

  it('keeps a legacy 1-index horizontalDist badge on the line midpoint instead of folding off-edge into "+1"', async () => {
    const { layoutConstraintBadges } = await import('../renderer/advancedDraw');
    // Line (10,0) -> (-2,0) after lengthening from -10 to -12 while zoomed tightly to [0, 10]
    const doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('seg', [10, 0], [-2, 0])],
      constraints: [
        { id: 'legacy-width', category: 'dimensional', kind: 'horizontalDist', entityIds: ['seg'], pointIndices: [1], targetValue: -12 },
      ],
    };
    const vp = { width: 880, height: 650 };
    const zoom = 75.22;
    const toScreen = (p: { x: number; y: number }) => ({
      x: vp.width / 2 + (p.x - 5) * zoom,
      y: vp.height / 2 - p.y * zoom,
    });
    const hits = layoutConstraintBadges(doc, toScreen, zoom, undefined, vp);
    const individual = hits.find((h) => h.constraint.id === 'legacy-width' && !h.overflowCount);
    expect(individual).toBeDefined();
    expect(individual!.anchorWorld.x).toBeCloseTo(4, 6);
    expect(individual!.anchorWorld.y).toBeCloseTo(0, 6);
  });
});

describe('Council round 6 (Neon): signed dx / dy match the solver', () => {
  it('a negative horizontal / vertical offset is a signed equation (the mirror side is NOT satisfied); 0 stays smooth', async () => {
    const { evalConstraintEquations, packFreeVariables } = await import('./dofAnalyzer');
    const a = L('a', [0, 0], [20, 20]);
    const map = new Map<string, CadEntity>([['a', a]]);
    const layout = packFreeVariables(map, ['a'], new Set());
    const res = (kind: 'horizontalDist' | 'verticalDist', target: number) =>
      evalConstraintEquations({ id: 'k', category: 'dimensional', kind, entityIds: ['a'] }, target, layout, layout.values, map)![0];
    expect(res('horizontalDist', 20)).toBeCloseTo(0, 9);
    expect(Math.abs(res('horizontalDist', -20))).toBeGreaterThan(1); // +20 on screen is not the requested -20
    expect(Math.abs(res('verticalDist', -20))).toBeGreaterThan(1);
    // Zero offset: the residual moves linearly with the gap (no |x| kink with a vanishing derivative).
    expect(res('horizontalDist', 0)).toBeCloseTo(20, 9);
  });
});

describe('Council round 7 (Opus): one variable over many separate sketches stays fast', () => {
  it('300 rectangles driven by one width: each grows to the right only, and the solve grows linearly with them', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    // n separate rectangles, auto-constrained, each bottom edge driven by the one variable w (120 -> 150).
    const build = (n: number) => {
      const entities: CadEntity[] = [];
      for (let i = 0; i < n; i++) {
        const x = (i % 20) * 200, y = Math.floor(i / 20) * 100;
        entities.push(L(`b${i}`, [x, y], [x + 120, y]), L(`r${i}`, [x + 120, y], [x + 120, y + 60]), L(`t${i}`, [x + 120, y + 60], [x, y + 60]), L(`l${i}`, [x, y + 60], [x, y]));
      }
      let doc: CadDocument = { ...createBlankDocument(), entities, parameters: resolveParameters([{ name: 'w', expression: '120', value: 0 }]).resolved };
      doc = run(doc, 'AUTOCONSTRAINT', entities.map((e) => e.id)).doc;
      const driven: ParametricConstraint[] = Array.from({ length: n }, (_, i) => ({ id: `w${i}`, category: 'dimensional', kind: 'distance', entityIds: [`b${i}`], expression: 'w', targetValue: 120 }));
      doc = { ...doc, constraints: [...(doc.constraints ?? []), ...driven] };
      return { doc, driven };
    };
    const params = resolveParameters([{ name: 'w', expression: '150', value: 0 }]).resolved;
    const solve = ({ doc, driven }: ReturnType<typeof build>) =>
      solveConstraintsSafe(
        { ...doc, parameters: params },
        { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
      );
    // Built once per size: the solve returns a new document and never changes its input.
    const inputs = new Map([75, 300].map((n) => [n, build(n)] as const));
    const N = 300;
    const sol = solve(inputs.get(N)!);
    expect(sol.rolledBack).toBe(false);
    for (const i of [0, 137, N - 1]) {
      const b = line(sol.doc, `b${i}`);
      expect(len(b)).toBeCloseTo(150, 4);
      expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo((i % 20) * 200, 4);
    }
    // b979c17 ran the whole-drawing DOF analysis once per sketch: about n^2, 7.5 s at n = 300. Measured as growth
    // (75 -> 300 rectangles, same load on both), not as a time limit, so a busy PC cannot fail it.
    expectGrowth({
      label: 'one variable over n separate rectangles',
      sizes: [75, 300],
      prepare: (n) => inputs.get(n)!,
      measure: (input) => solve(input),
      check: (r) => expect(r.rolledBack).toBe(false),
    });
  });
});

describe('Council round 7 (Sol): symmetry about the plate edge keeps the plate anchored', () => {
  it('width drives the plate edge AND a line mirrored about that edge: the plate still grows to the right only', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        L('s1', [10, 20], [130, 20]), L('s2', [10, -20], [130, -20]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = run(doc, 'DCDISTANCE', ['b'], 'width').doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['s1', 's2', 'b'] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['s1'], expression: 'width' });
    expect(dim.ok).toBe(true);
    doc = dim.doc;
    const params = resolveParameters([{ name: 'width', expression: '150', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    expect(driven.length).toBe(2);
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    const b = line(sol.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(Math.min(b.p1.y, b.p2.y)).toBeCloseTo(0, 4);
    const s1 = line(sol.doc, 's1'), s2 = line(sol.doc, 's2');
    expect(len(s1)).toBeCloseTo(150, 4);
    // still mirrored about the plate edge (y = 0)
    expect(s2.p1.x).toBeCloseTo(s1.p1.x, 4);
    expect(s2.p1.y).toBeCloseTo(-s1.p1.y, 4);
    expect(s2.p2.y).toBeCloseTo(-s1.p2.y, 4);
  });
});

describe('Council round 7 (Neon): per-sketch solve keeps associative dimensions in sync', () => {
  it('a dimension bound to the plate edge follows when a shared variable drives two separate sketches', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        L('s', [300, 0], [380, 0]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = run(doc, 'DIMLINEAR', [], '0,0', '120,0', '60,-15').doc;
    const dim0 = doc.entities.find((e) => e.type === 'dimension') as CadEntity & { assocRef2?: { entityId: string } };
    expect(dim0?.assocRef2?.entityId).toBe('b');
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: 'width' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['s'], expression: 'width' }).doc;
    const params = resolveParameters([{ name: 'width', expression: '150', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    expect(len(line(sol.doc, 'b'))).toBeCloseTo(150, 4);
    const dim = sol.doc.entities.find((e) => e.id === dim0.id) as CadEntity & { p1: { x: number }; p2: { x: number } };
    expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(150, 4);
  });
});

describe('Council round 8 (Sol): midpoint and polyline symmetry axes keep the plate reference end', () => {
  const grow = async (doc: CadDocument, from: number, to: number) => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    const params = resolveParameters([{ name: 'width', expression: String(to), value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    expect(driven.length).toBeGreaterThan(0);
    void from;
    return solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
  };

  it('midpoint axis (top edge mirrored to a separate line): a new 150 dimension and a variable edit both grow to the right', async () => {
    const { resolveParameters } = await import('./expressions');
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        L('m', [120, -60], [0, -60]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    // Top edge mirrored to a separate line about the inferred midpoint axis (y = 0): plate and mirror form one sketch.
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['t', 'm'] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    const direct = run(doc, 'DCDISTANCE', ['b'], '150').doc;
    expect(len(line(direct, 'b'))).toBeCloseTo(150, 4);
    expect(Math.min(line(direct, 'b').p1.x, line(direct, 'b').p2.x)).toBeCloseTo(0, 4);
    doc = run(doc, 'DCDISTANCE', ['b'], 'width').doc;
    const sol = await grow(doc, 120, 150);
    expect(sol.rolledBack).toBe(false);
    const b = line(sol.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(len(line(sol.doc, 'l'))).toBeCloseTo(60, 4);
    const t = line(sol.doc, 't'), m = line(sol.doc, 'm');
    expect(m.p1.x).toBeCloseTo(t.p1.x, 4);
    expect(m.p1.y).toBeCloseTo(-t.p1.y, 4);
  });

  it('polyline plate as the axis of two mirrored lines: dimension on its first segment grows to the right', async () => {
    const { resolveParameters } = await import('./expressions');
    const plate = {
      id: 'P', type: 'polyline', layer: '0', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 60 }, { x: 0, y: 60 }],
    } as unknown as CadEntity;
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [plate, L('s1', [10, 20], [130, 20]), L('s2', [10, -20], [130, -20])],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['P']).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['s1', 's2', 'P'] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['P'], expression: 'width' });
    expect(dim.ok).toBe(true);
    doc = dim.doc;
    const sol = await grow(doc, 120, 150);
    expect(sol.rolledBack).toBe(false);
    const v = (sol.doc.entities.find((e) => e.id === 'P') as unknown as { vertices: Array<{ x: number; y: number }> }).vertices;
    expect(v[0].x).toBeCloseTo(0, 4);
    expect(v[0].y).toBeCloseTo(0, 4);
    expect(Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y)).toBeCloseTo(150, 4);
    const s1 = line(sol.doc, 's1'), s2 = line(sol.doc, 's2');
    expect(s2.p1.y).toBeCloseTo(-s1.p1.y, 4);
  });

  it('DOF Check: a mirror of a fixed object about a fixed axis is fully defined (line and circle)', async () => {
    const { analyzeParametricDof } = await import('./dofAnalyzer');
    let doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('ax', [0, -50], [0, 50]), L('a', [-30, 0], [-10, 20]), L('b', [10, 0], [30, 20]), C('ca', [-40, 30], 5), C('cb', [40, 30], 5)],
    };
    for (const id of ['ax', 'a', 'ca']) doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: [id] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['a', 'b', 'ax'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['ca', 'cb', 'ax'] }).doc;
    expect(doc.constraints!.filter((c) => c.kind === 'symmetric').length).toBe(2);
    const dof = analyzeParametricDof(doc);
    expect(dof.underConstrainedIds).not.toContain('b');
    expect(dof.underConstrainedIds).not.toContain('cb');
    expect(dof.fullyConstrainedIds).toEqual(expect.arrayContaining(['b', 'cb']));
    expect(dof.conflictingConstraintIds).toEqual([]);
  });
});

describe('Council round 8 (Neon): several mirrored pairs on one axis stay on the minimal-change path', () => {
  it('four mirrored line pairs about the plate edge: width 120 -> 150 grows the plate to the right only', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    const pairs: CadEntity[] = [];
    for (let i = 0; i < 4; i++) {
      const y = 10 + i * 8;
      pairs.push(L(`u${i}`, [10 + i * 5, y], [40 + i * 5, y]), L(`d${i}`, [10 + i * 5, -y], [40 + i * 5, -y]));
    }
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]), ...pairs],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = run(doc, 'DCDISTANCE', ['b'], 'width').doc;
    for (let i = 0; i < 4; i++) {
      const r = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: [`u${i}`, `d${i}`, 'b'] });
      expect(r.ok).toBe(true);
      doc = r.doc;
    }
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['u0'], expression: 'width' }).doc;
    const params = resolveParameters([{ name: 'width', expression: '150', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    const b = line(sol.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(Math.max(Math.abs(b.p1.y), Math.abs(b.p2.y))).toBeCloseTo(0, 4);
    for (let i = 0; i < 4; i++) {
      const u = line(sol.doc, `u${i}`), d = line(sol.doc, `d${i}`);
      expect(d.p1.y).toBeCloseTo(-u.p1.y, 4);
      expect(d.p2.x).toBeCloseTo(u.p2.x, 4);
    }
  });
});

describe('Council round 9 (Opus): a midpoint-axis mirror keeps one freedom in DOF Check', () => {
  it.each(['point', 'line', 'circle'] as const)('fixed %s + symmetric without an axis: the mirror is under-defined with 1 DOF left', async (kind) => {
    const { analyzeParametricDof } = await import('./dofAnalyzer');
    const pt = (id: string, x: number, y: number) => ({ id, type: 'point', layer: '0', position: { x, y } }) as unknown as CadEntity;
    const pair =
      kind === 'point' ? [pt('a', -20, 5), pt('b', 20, 5)] : kind === 'line' ? [L('a', [-30, 0], [-10, 20]), L('b', [10, 0], [30, 20])] : [C('a', [-40, 30], 5), C('b', [40, 30], 5)];
    let doc: CadDocument = { ...createBlankDocument(), entities: pair };
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['a'] }).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['a', 'b'] });
    expect(sym.ok).toBe(true);
    const dof = analyzeParametricDof(sym.doc);
    expect(dof.underConstrainedIds).toContain('b');
    expect(dof.entities.b.remainingDof).toBe(1);
  });
});

describe('Council round 9 (Sol): the merged stylesheet stays well-formed', () => {
  it('styles.css has balanced braces and the parametric rules never swallow the next block', async () => {
    const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
    const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: string) => string };
    const css = readFileSync('src/styles.css', 'utf8');
    let bare = '';
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end < 0 ? css.length : end + 1;
        continue;
      }
      bare += css[i];
    }
    let depth = 0;
    let minDepth = 0;
    for (const ch of bare) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      minDepth = Math.min(minDepth, depth);
    }
    expect(minDepth).toBe(0);
    expect(depth).toBe(0);
    const at = bare.indexOf('.param-alert .mini-btn {');
    expect(at).toBeGreaterThan(0);
    const body = bare.slice(at + '.param-alert .mini-btn {'.length);
    expect(body.indexOf('}')).toBeLessThan(body.indexOf('{'));
  });
});

describe('Council round 9 (Sol): a mirrored polyline plate grows from its reference end', () => {
  it.each([
    ['P first', ['P', 'Q', 'ax']],
    ['Q first', ['Q', 'P', 'ax']],
  ] as const)('%s: width 120 -> 150 keeps the left end at x = 0 and the mirror exact', async (_label, order) => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    const poly = (id: string, pts: Array<[number, number]>) =>
      ({ id, type: 'polyline', layer: '0', closed: true, vertices: pts.map(([x, y]) => ({ x, y })) }) as unknown as CadEntity;
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'width', expression: '120', value: 0 }]).resolved,
      entities: [
        poly('P', [[0, 0], [120, 0], [120, 60], [0, 60]]),
        poly('Q', [[0, -20], [120, -20], [120, -80], [0, -80]]),
        L('ax', [-20, -10], [200, -10]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['P']).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['ax'] }).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: [...order] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['P'], expression: 'width' });
    expect(dim.ok).toBe(true);
    doc = dim.doc;
    const params = resolveParameters([{ name: 'width', expression: '150', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'width');
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    const vs = (id: string) => (sol.doc.entities.find((e) => e.id === id) as unknown as { vertices: Array<{ x: number; y: number }> }).vertices;
    const P = vs('P'), Q = vs('Q');
    expect(P[0].x).toBeCloseTo(0, 4);
    expect(P[0].y).toBeCloseTo(0, 4);
    expect(Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y)).toBeCloseTo(150, 4);
    for (let i = 0; i < 4; i++) {
      expect(Q[i].x).toBeCloseTo(P[i].x, 4);
      expect(Q[i].y).toBeCloseTo(-20 - P[i].y, 4);
    }
  });
});

describe('Council round 9 (Sol): DOF Check for an arc mirror about a fixed axis', () => {
  it('fixed arc mirrored about a fixed line: the mirror arc is fully defined', async () => {
    const { analyzeParametricDof } = await import('./dofAnalyzer');
    const arc = (id: string, cx: number, s0: number, s1: number) =>
      ({ id, type: 'arc', layer: '0', center: { x: cx, y: 0 }, radius: 10, startAngle: s0, endAngle: s1 }) as unknown as CadEntity;
    let doc: CadDocument = { ...createBlankDocument(), entities: [L('ax', [0, -50], [0, 50]), arc('a', -30, 0, Math.PI / 2), arc('b', 30, Math.PI / 2, Math.PI)] };
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['ax'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['a'] }).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['a', 'b', 'ax'] });
    expect(sym.ok).toBe(true);
    const dof = analyzeParametricDof(sym.doc);
    expect(dof.fullyConstrainedIds).toContain('b');
  });
});

describe('Council round 9 (Neon): the midpoint axis stays where the stored geometry puts it', () => {
  it('top edge mirrored about the midpoint axis: a taller plate moves the mirror too (as the classic solver)', async () => {
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    let doc: CadDocument = {
      ...createBlankDocument(),
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        L('m', [120, -60], [0, -60]),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['t', 'm'] }).doc;
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['l'], expression: '60' });
    expect(dim.ok).toBe(true);
    doc = dim.doc;
    const h = doc.constraints!.find((c) => c.kind === 'distance' && c.entityIds[0] === 'l')!;
    const edited: CadDocument = { ...doc, constraints: doc.constraints!.map((c) => (c.id === h.id ? { ...c, expression: '80', targetValue: 80 } : c)) };
    const sol = solveConstraintsSafe(edited, { minimalChange: anchorsForConstraints([h], edited.entities), scopeEntityIds: new Set(h.entityIds) });
    expect(sol.rolledBack).toBe(false);
    const t = line(sol.doc, 't'), m = line(sol.doc, 'm');
    expect(len(line(sol.doc, 'l'))).toBeCloseTo(80, 4);
    expect(m.p1.y).toBeCloseTo(-t.p1.y, 4);
    expect(m.p2.y).toBeCloseTo(-t.p2.y, 4);
  });
});

describe('Council round 10 (Opus): DOF Check only counts a polyline mirror the solver can place', () => {
  it('a legacy symmetric rule between polylines of different vertex counts does not read as fully defined', async () => {
    const { analyzeParametricDof } = await import('./dofAnalyzer');
    const poly = (id: string, closed: boolean, pts: Array<[number, number]>) =>
      ({ id, type: 'polyline', layer: '0', closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as unknown as CadEntity;
    let doc: CadDocument = {
      ...createBlankDocument(),
      entities: [L('ax', [0, -50], [0, 50]), poly('a', true, [[-40, 0], [-10, 0], [-10, 20], [-40, 20]]), poly('b', false, [[10, 0], [40, 0], [40, 20]])],
    };
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['ax'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['a'] }).doc;
    // As stored by an older drawing: the classic solver cannot satisfy it (different vertex count / closed flag).
    const legacy: CadDocument = {
      ...doc,
      constraints: [...(doc.constraints ?? []), { id: 'sym-legacy', category: 'geometric', kind: 'symmetric', entityIds: ['a', 'b', 'ax'] }],
    };
    const dof = analyzeParametricDof(legacy);
    expect(dof.fullyConstrainedIds).not.toContain('b');
  });
});

describe('Council round 10 (Opus): each sketch of a split solve grows from its own reference', () => {
  it('two plates with their own width variables: both grow to the right and the dimension on the second plate follows', async () => {
    const { resolveParameters } = await import('./expressions');
    const { solveConstraintsSafe } = await import('./dofAnalyzer');
    const { anchorsForConstraints } = await import('./minimalSolver');
    const plate = (p: string, x: number) => [
      L(`${p}b`, [x, 0], [x + 120, 0]), L(`${p}r`, [x + 120, 0], [x + 120, 60]), L(`${p}t`, [x + 120, 60], [x, 60]), L(`${p}l`, [x, 60], [x, 0]),
    ];
    let doc: CadDocument = {
      ...createBlankDocument(),
      parameters: resolveParameters([{ name: 'wa', expression: '120', value: 0 }, { name: 'wb', expression: '120', value: 0 }]).resolved,
      entities: [...plate('A', 0), ...plate('B', 300)],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['Ab', 'Ar', 'At', 'Al', 'Bb', 'Br', 'Bt', 'Bl']).doc;
    doc = run(doc, 'DIMLINEAR', [], '300,0', '420,0', '360,-15').doc;
    const dim0 = doc.entities.find((e) => e.type === 'dimension') as CadEntity & { assocRef2?: { entityId: string } };
    expect(dim0?.assocRef2?.entityId).toBe('Bb');
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['Ab'], expression: 'wa' }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['Bb'], expression: 'wb' }).doc;
    const params = resolveParameters([{ name: 'wa', expression: '150', value: 0 }, { name: 'wb', expression: '90', value: 0 }]).resolved;
    const driven = doc.constraints!.filter((c) => c.expression === 'wa' || c.expression === 'wb');
    expect(driven.length).toBe(2);
    const sol = solveConstraintsSafe(
      { ...doc, parameters: params },
      { minimalChange: anchorsForConstraints(driven, doc.entities), scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) },
    );
    expect(sol.rolledBack).toBe(false);
    const a = line(sol.doc, 'Ab'), b = line(sol.doc, 'Bb');
    expect(len(a)).toBeCloseTo(150, 4);
    expect(Math.min(a.p1.x, a.p2.x)).toBeCloseTo(0, 4);
    expect(len(b)).toBeCloseTo(90, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(300, 4);
    expect(len(line(sol.doc, 'Bl'))).toBeCloseTo(60, 4);
    const dim = sol.doc.entities.find((e) => e.id === dim0.id) as CadEntity & { p1: { x: number }; p2: { x: number } };
    expect(Math.abs(dim.p2.x - dim.p1.x)).toBeCloseTo(90, 4);
  });
});

describe('Council round 10 (Sol): an arc mirrored about the plate edge keeps the reference end', () => {
  it('two arcs mirrored about the bottom edge: a new 150 length grows the plate to the right only', async () => {
    const arc = (id: string, cx: number, cy: number, s0: number, s1: number) =>
      ({ id, type: 'arc', layer: '0', center: { x: cx, y: cy }, radius: 10, startAngle: s0, endAngle: s1 }) as unknown as CadEntity;
    let doc: CadDocument = {
      ...createBlankDocument(),
      entities: [
        L('b', [0, 0], [120, 0]), L('r', [120, 0], [120, 60]), L('t', [120, 60], [0, 60]), L('l', [0, 60], [0, 0]),
        arc('a1', 40, 20, 0, Math.PI / 2), arc('a2', 40, -20, -Math.PI / 2, 0),
      ],
    };
    doc = run(doc, 'AUTOCONSTRAINT', ['b', 'r', 't', 'l']).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['a1', 'a2', 'b'] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['b'], expression: '150' });
    expect(dim.ok).toBe(true);
    const b = line(dim.doc, 'b');
    expect(len(b)).toBeCloseTo(150, 4);
    expect(Math.min(b.p1.x, b.p2.x)).toBeCloseTo(0, 4);
    expect(Math.min(b.p1.y, b.p2.y)).toBeCloseTo(0, 4);
    const a1 = dim.doc.entities.find((e) => e.id === 'a1') as CadEntity & { center: { x: number; y: number } };
    const a2 = dim.doc.entities.find((e) => e.id === 'a2') as CadEntity & { center: { x: number; y: number } };
    expect(a2.center.x).toBeCloseTo(a1.center.x, 4);
    expect(a2.center.y).toBeCloseTo(-a1.center.y, 4);
  });
});

describe('Council round 10 (Sol): one object with several rules asks before DELCONSTRAINT removes them', () => {
  it('a single marked edge carrying several rules needs Yes; an edge with one rule goes directly', () => {
    const doc = run(fixture(), 'AUTOCONSTRAINT', []).doc;
    const n = doc.constraints!.length;
    const onB = doc.constraints!.filter((c) => c.entityIds.includes('b')).length;
    expect(onB).toBeGreaterThan(1);
    const r = startCommand('DELCONSTRAINT', doc, new Set(['b']));
    expect(r.docPatch).toBeUndefined();
    expect(r.nextState?.name).toBe('DELCONSTRAINT');
    const yes = handleCommandInput(r.nextState!, 'YES', doc, null, 5);
    expect(yes.docPatch!(doc).constraints!.length).toBe(n - onB);
    const single: CadDocument = { ...doc, constraints: doc.constraints!.filter((c) => !c.entityIds.includes('b') || c === doc.constraints!.find((k) => k.entityIds.includes('b'))) };
    const one = startCommand('DELCONSTRAINT', single, new Set(['b']));
    expect(one.docPatch).toBeDefined();
    expect(one.docPatch!(single).constraints!.length).toBe(single.constraints!.length - 1);
  });
});

describe('Council round 10 (Sol): a mirror axis with one pinned end keeps its length free in DOF Check', () => {
  it('fixed mirror partners + one fixed axis end: the axis is under-defined; a length makes it fully defined', async () => {
    const { analyzeParametricDof } = await import('./dofAnalyzer');
    let doc: CadDocument = { ...createBlankDocument(), entities: [L('ax', [0, 0], [0, 10]), L('a', [-20, 0], [-20, 30]), L('b', [20, 0], [20, 30])] };
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['a'] }).doc;
    doc = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'fix', entityIds: ['b'] }).doc;
    const sym = tryApplyConstraintSafely(doc, { category: 'geometric', kind: 'symmetric', entityIds: ['a', 'b', 'ax'] });
    expect(sym.ok).toBe(true);
    doc = sym.doc;
    // GCFIX clicked near the axis' lower end pins only that point.
    doc = { ...doc, constraints: [...doc.constraints!, { id: 'pin-ax', category: 'geometric', kind: 'fix', entityIds: ['ax'], pointIndices: [0], anchorPoints: [{ x: 0, y: 0 }] }] };
    const before = analyzeParametricDof(doc);
    expect(before.underConstrainedIds).toContain('ax');
    expect(before.entities.ax.remainingDof).toBeCloseTo(1, 6);
    const dim = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['ax'], expression: '12' });
    expect(dim.ok).toBe(true);
    const after = analyzeParametricDof(dim.doc);
    expect(after.fullyConstrainedIds).toContain('ax');
    expect(after.overConstrainedIds).not.toContain('ax');
  });
});

describe('Council round 10 (Sol): every "> 0" message names the formula the same way', () => {
  it('Builder: width-3 with width = 2 names the formula; a plain -1 does not', async () => {
    const { resolveParameters } = await import('./expressions');
    const doc: CadDocument = { ...createBlankDocument(), entities: [L('a', [0, 0], [50, 0])], parameters: resolveParameters([{ name: 'width', expression: '2', value: 0 }]).resolved };
    const f = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: 'width-3', lang: 'en' });
    expect(f.ok).toBe(false);
    expect(f.warning).toContain('(width-3)');
    expect(f.warning).toContain('-1');
    const p = tryApplyConstraintSafely(doc, { category: 'dimensional', kind: 'distance', entityIds: ['a'], expression: '-1', lang: 'en' });
    expect(p.ok).toBe(false);
    expect(p.warning).not.toContain('(-1)');
  });
});
