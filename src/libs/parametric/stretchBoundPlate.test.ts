import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type ParametricConstraint } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';
import { resolveParameters } from './expressions';
import { planBoundGrip } from './boundGrip';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const DIMS = new Set(['distance', 'horizontalDist', 'verticalDist', 'diameter', 'radius']);
let seq = 0;
const rule = (kind: ParametricConstraint['kind'], entityIds: string[], extra: Partial<ParametricConstraint> = {}): ParametricConstraint =>
  ({ id: `sb${++seq}`, category: DIMS.has(kind) ? 'dimensional' : 'geometric', kind, entityIds, ...extra }) as ParametricConstraint;
const line = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const circle = (id: string, x: number, y: number): CadEntity => ({ ...base, id, type: 'circle', center: { x, y }, radius: 4.5 }) as CadEntity;

function boundPlate(opts: {
  shape?: 'polyline' | 'lines';
  widthExpr?: string;
  paramBExpr?: string;
  paramHExpr?: string;
  shareB?: boolean;
  holes?: boolean;
} = {}): CadDocument {
  const shape = opts.shape ?? 'polyline';
  const widthExpr = opts.widthExpr ?? 'B';
  const holes = opts.holes ?? true;
  const doc = createBlankDocument();
  const entities: CadEntity[] = [];
  const cons: ParametricConstraint[] = [];
  if (shape === 'polyline') {
    entities.push({
      ...base,
      id: 'pl',
      type: 'polyline',
      closed: true,
      vertices: [[0, 0], [200, 0], [200, 120], [0, 120]].map(([x, y]) => ({ x, y, bulge: 0 })),
    } as CadEntity);
    cons.push(
      rule('horizontal', ['pl'], { pointIndices: [0, 1] }),
      rule('horizontal', ['pl'], { pointIndices: [2, 3] }),
      rule('vertical', ['pl'], { pointIndices: [1, 2] }),
      rule('vertical', ['pl'], { pointIndices: [3, 0] }),
      rule('distance', ['pl'], { id: 'dB', expression: widthExpr, pointIndices: [0, 1], targetValue: 200 }),
      rule('distance', ['pl'], { id: 'dH', expression: opts.shareB ? 'B' : 'H', pointIndices: [3, 0], targetValue: opts.shareB ? 200 : 120 }),
    );
    if (opts.shareB) {
      const pl = entities[0] as Extract<CadEntity, { type: 'polyline' }>;
      pl.vertices[2].y = 200;
      pl.vertices[3].y = 200;
    }
  } else {
    const H = opts.shareB ? 200 : 120;
    entities.push(
      line('l0', [0, 0], [200, 0]),
      line('l1', [200, 0], [200, H]),
      line('l2', [200, H], [0, H]),
      line('l3', [0, H], [0, 0]),
    );
    for (let k = 0; k < 4; k++) cons.push(rule('coincident', [`l${k}`, `l${(k + 1) % 4}`], { pointIndices: [1, 0] }));
    cons.push(
      rule('horizontal', ['l0']),
      rule('horizontal', ['l2']),
      rule('vertical', ['l1']),
      rule('vertical', ['l3']),
      rule('distance', ['l0'], { id: 'dB', expression: widthExpr, pointIndices: [0, 1], targetValue: 200 }),
      rule('distance', ['l3'], { id: 'dH', expression: opts.shareB ? 'B' : 'H', pointIndices: [0, 1], targetValue: H }),
    );
  }
  if (holes) {
    const H = opts.shareB ? 200 : 120;
    const ref = (corner: 'll' | 'lr' | 'ur' | 'ul'): [string, number] =>
      shape === 'polyline'
        ? ['pl', { ll: 0, lr: 1, ur: 2, ul: 3 }[corner]]
        : ({ ll: ['l0', 0], lr: ['l0', 1], ur: ['l1', 1], ul: ['l3', 0] } as Record<string, [string, number]>)[corner];
    const spots = [
      { id: 'h1', x: 15, y: 15, corner: 'll' as const },
      { id: 'h2', x: 185, y: 15, corner: 'lr' as const },
      { id: 'h3', x: 185, y: H - 15, corner: 'ur' as const },
      { id: 'h4', x: 15, y: H - 15, corner: 'ul' as const },
    ];
    for (const s of spots) {
      entities.push(circle(s.id, s.x, s.y));
      const [eid, idx] = ref(s.corner);
      const left = s.corner === 'll' || s.corner === 'ul';
      const low = s.corner === 'll' || s.corner === 'lr';
      cons.push(
        left
          ? rule('horizontalDist', [eid, s.id], { expression: 'A', pointIndices: [idx, 2] })
          : rule('horizontalDist', [s.id, eid], { expression: 'A', pointIndices: [2, idx] }),
      );
      cons.push(
        low
          ? rule('verticalDist', [eid, s.id], { expression: 'A', pointIndices: [idx, 2] })
          : rule('verticalDist', [s.id, eid], { expression: 'A', pointIndices: [2, idx] }),
      );
      cons.push(s.id === 'h1' ? rule('diameter', ['h1'], { expression: 'D' }) : rule('equal', ['h1', s.id]));
    }
  }
  doc.entities = entities;
  doc.constraints = cons;
  doc.parameters = resolveParameters([
    { name: 'B', expression: opts.paramBExpr ?? '200', value: 200 },
    { name: 'H', expression: opts.paramHExpr ?? '120', value: 120 },
    { name: 'A', expression: '15', value: 15 },
    { name: 'D', expression: '9', value: 9 },
  ]).resolved;
  return doc;
}

function commitWithResolve(prev: CadDocument, res: ReturnType<typeof startCommand>): CadDocument {
  if (!res.docPatch) return prev;
  const patched = res.docPatch(prev);
  if (res.preSolved || (patched.constraints?.length ?? 0) === 0) return patched;
  const scope = computeSolveScope(prev, patched);
  const solved = solveConstraintsSafe(patched, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
  return solved.rolledBack ? prev : solved.doc;
}

const r2 = (v: number) => Number(v.toFixed(2)) + 0;
function rectCorners(doc: CadDocument, shape: 'polyline' | 'lines'): Array<[number, number]> {
  if (shape === 'polyline') {
    const pl = doc.entities.find((e) => e.id === 'pl') as Extract<CadEntity, { type: 'polyline' }>;
    return pl.vertices.map((v) => [r2(v.x), r2(v.y)]);
  }
  return ['l0', 'l1', 'l2', 'l3'].map((id) => {
    const l = doc.entities.find((e) => e.id === id) as Extract<CadEntity, { type: 'line' }>;
    return [r2(l.p1.x), r2(l.p1.y)];
  });
}
function holeCenters(doc: CadDocument): Array<[string, number, number]> {
  return doc.entities
    .filter((e): e is Extract<CadEntity, { type: 'circle' }> => e.type === 'circle')
    .map((c) => [c.id, r2(c.center.x), r2(c.center.y)]);
}

function runStretchRightEdge(doc: CadDocument, dx = 50) {
  let st = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st, { x: 210, y: 130 }, doc, 2).nextState!;
  st = handleCommandPoint(st, { x: 190, y: -10 }, doc, 2).nextState!;
  st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
  const res = handleCommandPoint(st, { x: dx, y: 0 }, doc, 2);
  return { res, doc: commitWithResolve(doc, res) };
}

describe('Fix B: STRETCH, LENGTHEN, and grips on a bound plate', () => {
  it('STRETCH right edge +50 mm updates plain variable B from 200 to 250, keeps origin (0,0), and moves holes with edges', () => {
    for (const shape of ['polyline', 'lines'] as const) {
      const start = boundPlate({ shape });
      const { res, doc } = runStretchRightEdge(start, 50);
      expect(res.pushUndo).toBe(true);
      expect(doc.parameters?.find((p) => p.name === 'B')?.value).toBe(250);
      expect(doc.parameters?.find((p) => p.name === 'B')?.expression).toBe('250');
      expect(rectCorners(doc, shape)).toEqual([[0, 0], [250, 0], [250, 120], [0, 120]]);
      expect(holeCenters(doc)).toEqual([['h1', 15, 15], ['h2', 235, 15], ['h3', 235, 105], ['h4', 15, 105]]);
    }
  });

  it('STRETCH updates a direct plain numeric constraint (200 -> 250) when no variable is used', () => {
    const start = boundPlate({ shape: 'polyline', widthExpr: '200' });
    const { res, doc } = runStretchRightEdge(start, 50);
    expect(res.pushUndo).toBe(true);
    const dB = doc.constraints?.find((c) => c.id === 'dB');
    expect(dB?.targetValue).toBe(250);
    expect(dB?.expression).toBe('250');
    expect(rectCorners(doc, 'polyline')).toEqual([[0, 0], [250, 0], [250, 120], [0, 120]]);
  });

  it('STRETCH refuses without changing anything when width is an expression/formula and explains why', () => {
    const start = boundPlate({ shape: 'polyline', paramBExpr: 'H + 80' });
    const { res, doc } = runStretchRightEdge(start, 50);
    expect(res.docPatch).toBeUndefined();
    expect(rectCorners(doc, 'polyline')).toEqual([[0, 0], [200, 0], [200, 120], [0, 120]]);
    expect(holeCenters(doc)).toEqual([['h1', 15, 15], ['h2', 185, 15], ['h3', 185, 105], ['h4', 15, 105]]);
    expect((res.logs ?? []).join(' ')).toMatch(/formula|expression|B/i);
  });

  it('STRETCH refuses without changing anything when width variable B is shared with another rule or parameter', () => {
    const sharedRuleDoc = boundPlate({ shape: 'polyline', shareB: true });
    const r1 = runStretchRightEdge(sharedRuleDoc, 50);
    expect(r1.res.docPatch).toBeUndefined();
    expect(rectCorners(r1.doc, 'polyline')).toEqual([[0, 0], [200, 0], [200, 200], [0, 200]]);
    expect((r1.res.logs ?? []).join(' ')).toMatch(/shared|other|B/i);

    const sharedParamDoc = boundPlate({ shape: 'polyline', paramHExpr: 'B * 0.6' });
    const r2 = runStretchRightEdge(sharedParamDoc, 50);
    expect(r2.res.docPatch).toBeUndefined();
    expect(rectCorners(r2.doc, 'polyline')).toEqual([[0, 0], [200, 0], [200, 120], [0, 120]]);
    expect((r2.res.logs ?? []).join(' ')).toMatch(/shared|other|B/i);
  });

  it('STRETCH accepts C for crossing window and keeps waiting for base point on empty Enter after window', () => {
    const doc = boundPlate({ shape: 'polyline' });
    let st = startCommand('STRETCH', doc, new Set()).nextState!;
    const afterC = handleCommandInput(st, 'C', doc, null, 2);
    expect(afterC.nextState).not.toBeNull();
    expect(afterC.nextState?.step).toBe(0);
    st = handleCommandPoint(afterC.nextState!, { x: 210, y: 130 }, doc, 2).nextState!;
    st = handleCommandPoint(st, { x: 190, y: -10 }, doc, 2).nextState!;
    expect(st.step).toBe(2);
    // Empty Enter right after crossing window must NOT cancel STRETCH
    const afterEnter = handleCommandInput(st, '', doc, null, 2);
    expect(afterEnter.nextState).not.toBeNull();
    expect(afterEnter.nextState?.step).toBe(2);
    st = handleCommandPoint(afterEnter.nextState!, { x: 0, y: 0 }, doc, 2).nextState!;
    const done = handleCommandPoint(st, { x: 50, y: 0 }, doc, 2);
    const finalDoc = commitWithResolve(doc, done);
    expect(finalDoc.parameters?.find((p) => p.name === 'B')?.value).toBe(250);
  });

  it('LENGTHEN DE +50 on bottom line of a bound 4-line plate updates B to 250 without breaking corners, and refuses formula/shared', () => {
    const start = boundPlate({ shape: 'lines' });
    let st = startCommand('LENGTHEN', start, new Set()).nextState!;
    st = handleCommandInput(st, 'DE', start, null, 2).nextState!;
    st = handleCommandInput(st, '50', start, null, 2).nextState!;
    const res = handleCommandPoint(st, { x: 190, y: 0 }, start, 5);
    const after = commitWithResolve(start, res);
    expect(res.pushUndo).toBe(true);
    expect(after.parameters?.find((p) => p.name === 'B')?.value).toBe(250);
    expect(rectCorners(after, 'lines')).toEqual([[0, 0], [250, 0], [250, 120], [0, 120]]);
    expect(holeCenters(after)).toEqual([['h1', 15, 15], ['h2', 235, 15], ['h3', 235, 105], ['h4', 15, 105]]);
    expect(after.constraints?.length).toBe(start.constraints?.length);

    const formulaDoc = boundPlate({ shape: 'lines', paramBExpr: 'H + 80' });
    const resF = handleCommandPoint(st, { x: 190, y: 0 }, formulaDoc, 5);
    expect(resF.docPatch).toBeUndefined();
    expect((resF.logs ?? []).join(' ')).toMatch(/formula|expression|B/i);
  });

  it('Grip drag on an edge of a bound 4-line plate never shifts the whole plate', () => {
    const doc = boundPlate({ shape: 'lines' });
    const res = planBoundGrip(doc, 'l1', 'mid', { x: 250, y: 60 });
    expect(res.kind).toBe('held');
    if (res.kind === 'held') {
      expect(res.message).toContain('B');
      expect(res.actionLabel).toBe('Change B');
    }
  });
});
