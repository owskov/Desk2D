import { describe, expect, it } from 'vitest';
import {
  createBlankDocument, type ArcEntity, type CadEntity, type CircleEntity, type DimensionEntity,
  type DimensionalConstraintKind, type GeometricConstraintKind, type LineEntity, type ParametricConstraint, type PointEntity,
} from '../core/types';
import { arcEndpoints, dist, pt, signedDistPointToLine, type Point2D } from '../geom/index';
import {
  autoConstrainEntities, bindDimensionAssociations, deleteConstraintsForEntities, evalParamExpr,
  resolveParameters, solveConstraints, syncAssociativeDimensions, syncAssociativeHatches,
} from './index';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const line = (id: string, p1: Point2D, p2: Point2D): LineEntity => ({ ...base, id, type: 'line', p1, p2 });
const circle = (id: string, center: Point2D, radius: number): CircleEntity => ({ ...base, id, type: 'circle', center, radius });
const node = (id: string, x: number, y: number): PointEntity => ({ ...base, id, type: 'point', position: pt(x, y) });
const parameter = (name: string, expression: string) => ({ name, expression, value: 0 });
const geo = (kind: GeometricConstraintKind, entityIds: string[], pointIndices?: number[]): ParametricConstraint =>
  ({ id: kind + entityIds.join(), kind, category: 'geometric', entityIds, pointIndices });
const dim = (kind: DimensionalConstraintKind, entityIds: string[], target: number | string): ParametricConstraint =>
  ({ id: kind + entityIds.join(), kind, category: 'dimensional', entityIds,
    ...(typeof target === 'number' ? { targetValue: target } : { expression: target }) });
const drawing = (entities: CadEntity[], constraints: ParametricConstraint[] = []) => ({ ...createBlankDocument(), entities, constraints });
function solve(entities: CadEntity[], constraints: ParametricConstraint[]) {
  const input = drawing(entities, constraints);
  const original = structuredClone(input);
  const result = solveConstraints(input);
  expect(input).toEqual(original);
  expect(result.converged).toBe(true);
  expect(result.satisfiedCount).toBe(constraints.length);
  expect(result.maxError).toBeLessThanOrEqual(1e-6);
  return result.doc.entities;
}
const near = (a: Point2D, b: Point2D) => expect(dist(a, b)).toBeLessThanOrEqual(1e-6);

describe('CAD parameter expressions', () => {
  it('resolves forward references, right-associative powers, scientific numbers and degrees', () => {
    const p = resolveParameters([parameter('d2', 'd1 * 2 + 10'), parameter('d1', '1e2')]);
    expect(p.values).toEqual({ d1: 100, d2: 210 });
    expect(p.resolved.map(v => v.value)).toEqual([210, 100]);
    expect(p.errors).toEqual([]);
    expect(evalParamExpr('-2^2 + 2^3^2 + 2^-1', {})).toBe(508.5);
    expect(evalParamExpr('sin(30) + cos(60) + deg(rad(45)) + atan(1)', {})).toBeCloseTo(91);
    expect(evalParamExpr('max(floor(3.9), ceil(.1), abs(-5)) + min(round(2.7),sqrt(4))', {})).toBe(7);
  });
  it('isolates cycles, unresolved variables and malformed function calls', () => {
    const p = resolveParameters([parameter('a', 'b'), parameter('b', 'a'), parameter('width', '5'), parameter('x', 'missing')]);
    expect(p.values).toEqual({ width: 5 });
    expect(p.errors.join(' ')).toMatch(/circular dependency.*a -> b -> a/i);
    expect(p.errors.join(' ')).toMatch(/unknown parameter missing/i);
    for (const expr of ['globalThis.x', 'constructor(1)', '1/0', 'sqrt(-1)', 'sin(1,2)', '2 width', '(1+2', '5;2']) {
      expect(evalParamExpr(expr, {})).toBeNull();
    }
  });
});

describe('geometric constraints', () => {
  it('closes a rectangle around a fixed base with coupled endpoint and axis constraints', () => {
    const sides = [
      line('base', pt(0, 0), pt(10, 0)), line('right', pt(11, -1), pt(12, 7)),
      line('top', pt(9, 8), pt(-1, 6)), line('left', pt(1, 8), pt(1, -2)),
    ];
    const result = solve(sides, [
      geo('horizontal', ['top']), geo('vertical', ['left']), geo('vertical', ['right']),
      ...sides.map((s, i) => geo('coincident', [s.id, sides[(i + 1) % 4].id], [1, 0])), geo('fix', ['base']),
    ]) as LineEntity[];
    expect(result[0]).toEqual(sides[0]);
    result.forEach((s, i) => near(s.p2, result[(i + 1) % 4].p1));
    expect(result[1].p2.x).toBeCloseTo(10, 5);
    expect(result[3].p1.x).toBeCloseTo(0, 5);
    expect(result[2].p1.y).toBeCloseTo(result[2].p2.y, 5);
  });
  it.each(['parallel', 'perpendicular', 'collinear'] as const)('%s projects relative to a fixed line', kind => {
    const [l] = solve([line('l', pt(1, 2), pt(4, 6)), line('axis', pt(2, 0), pt(6, 0))],
      [geo(kind, ['l', 'axis']), geo('fix', ['axis'])]) as LineEntity[];
    if (kind === 'perpendicular') expect(l.p2.x).toBeCloseTo(l.p1.x);
    else expect(l.p2.y).toBeCloseTo(l.p1.y);
    if (kind === 'collinear') expect(l.p1.y).toBeCloseTo(0);
    else expect(dist(l.p1, l.p2)).toBeCloseTo(5);
  });
  it('makes round shapes concentric and equal while preserving the reference', () => {
    const a = circle('a', pt(1, 2), 7), b = circle('b', pt(3, 4), 2);
    const [left, right] = solve([a, b], [geo('concentric', ['a', 'b']), geo('equal', ['a', 'b'])]) as CircleEntity[];
    expect(left).toEqual(a); expect(right.center).toEqual(a.center); expect(right.radius).toBe(7);
  });
  it('matches line lengths without changing direction', () => {
    const [, b] = solve([line('a', pt(0, 0), pt(10, 0)), line('b', pt(0, 0), pt(3, 4))],
      [geo('equal', ['a', 'b'])]) as LineEntity[];
    near(b.p2, pt(6, 8));
  });
  it.each([true, false])('makes a line tangent to a circle with fixed line = %s', fixedLine => {
    const a = line('l', pt(0, 0), pt(10, 0)), b = circle('c', pt(4, 4), 2);
    const [l, c] = solve([a, b], [geo('tangent', ['l', 'c']), geo('fix', [fixedLine ? 'l' : 'c'])]) as [LineEntity, CircleEntity];
    expect(Math.abs(signedDistPointToLine(c.center, l.p1, l.p2))).toBeCloseTo(c.radius);
    expect(fixedLine ? l : c).toEqual(fixedLine ? a : b);
  });
  it.each([[2, 3], [8, 7]])('preserves the nearest circle tangency branch from distance %i', (distance, expected) => {
    const [a, b] = solve([circle('a', pt(0, 0), 5), circle('b', pt(distance, 0), 2)], [geo('tangent', ['a', 'b'])]) as CircleEntity[];
    expect(dist(a.center, b.center)).toBeCloseTo(expected);
  });
  it('touches a finite arc even when the tangent to its supporting circle would miss the sweep', () => {
    const arc: ArcEntity = { ...base, type: 'arc', id: 'a', center: pt(0, 0), radius: 3, startAngle: 0, endAngle: 0.2 };
    const [, l] = solve([arc, line('l', pt(-3, 4), pt(4, 4))], [geo('tangent', ['a','l']), geo('fix', ['a'])]) as [ArcEntity, LineEntity];
    const ends = arcEndpoints(arc);
    expect(Math.min(...[ends.start, ends.end].map(p => Math.abs(signedDistPointToLine(p, l.p1, l.p2))))).toBeCloseTo(0);
    expect(Math.abs(signedDistPointToLine(arc.center, l.p1, l.p2))).toBeCloseTo(3);
  });
  it('reflects the full line across an explicit axis', () => {
    const [, b] = solve([line('a',pt(2, 1),pt(4, 3)), line('b',pt(0, 1),pt(1, 1)), line('axis',pt(0, 0),pt(0, 8))],
      [geo('symmetric', ['a', 'b', 'axis'])]) as LineEntity[];
    near(b.p1, pt(-2, 1)); near(b.p2, pt(-4, 3));
  });
  it('aligns spline and arc endpoint tangents with a line while joining the endpoints', () => {
    const arc: ArcEntity = { ...base, type: 'arc', id: 'a', center: pt(10, 11), radius: 2, startAngle: 0, endAngle: 1 };
    const l = line('l', pt(0, 0), pt(6, 0));
    const [, a] = solve([l, arc], [geo('smooth', ['l','a'], [1, 0])]) as [LineEntity, ArcEntity];
    near(arcEndpoints(a).start, l.p2); expect(Math.cos(a.startAngle)).toBeCloseTo(0);
    const [, s] = solve([l, { ...base, id: 's', type: 'spline', points: [pt(1,3), pt(1,5), pt(5,5)], closed: false }],
      [geo('smooth', ['l', 's'], [1, 0])]);
    if (s.type !== 'spline') throw Error();
    near(s.points[0], l.p2); expect(s.points[1].y).toBeCloseTo(l.p2.y);
  });
  it('removes a cusp at two already coincident collinear endpoints', () => {
    const [, b] = solve([line('a',pt(0,0),pt(5,0)), line('b',pt(5,0),pt(3,0))],
      [geo('smooth',['a','b'],[1,0])]) as LineEntity[];
    near(b.p1,pt(5,0)); near(b.p2,pt(7,0));
  });
  it('uses the midpoint axis for two mirrored points and drives a selected polyline side', () => {
    const [, b, poly] = solve([node('a',1,1),node('b',9,2),
      { ...base, id:'p',type:'polyline',closed:false,vertices:[pt(0,0),pt(4,2),pt(7,8)] }],
      [geo('symmetric',['a','b']), geo('vertical',['p'],[1,2])]);
    if (b.type !== 'point' || poly.type !== 'polyline') throw Error();
    near(b.position,pt(9,1)); near(poly.vertices[0],pt(0,0)); near(poly.vertices[2],pt(4,8));
  });
  it('reports contradictory, missing and unresolved constraints against the final geometry', () => {
    const l = line('l', pt(0,0), pt(3,4));
    const bad = solveConstraints(drawing([l], [geo('fix',['l']), geo('horizontal',['l']), dim('distance',['l'],'missing'), geo('vertical',['deleted'])]), 4);
    expect(bad.converged).toBe(false); expect(bad.maxError).toBe(Infinity);
    expect(bad.satisfiedCount).toBe(1); expect(bad.doc.entities[0]).toEqual(l);
    const conflict = solveConstraints(drawing([l], [dim('distance',['l'],5), dim('distance',['l'],8)]), 3);
    expect(conflict.converged).toBe(false); expect(conflict.satisfiedCount).toBe(1); expect(conflict.maxError).toBeCloseTo(3);
  });
});

describe('driving dimensions and association', () => {
  it('drives a line length and circle radius from linked parameters', () => {
    const doc = { ...drawing([line('l', pt(1, 2), pt(4, 6)), circle('c', pt(0,0), 3)],
      [dim('distance',['l'],'d1'),dim('radius',['c'],'d2')]), parameters: [parameter('d2','d1 * 0.5'), parameter('d1','100')] };
    const result = solveConstraints(doc);
    expect(result.converged).toBe(true);
    const [l, c] = result.doc.entities as [LineEntity, CircleEntity];
    expect(dist(l.p1, l.p2)).toBeCloseTo(100); expect(c.radius).toBe(50);
    expect(result.doc.parameters?.map(p => p.value)).toEqual([50,100]);
  });
  it('drives point offsets, diameter and a directed angle', () => {
    const [, b, c, l] = solve([node('a',1,2), node('b',3,4), circle('c',pt(0,0),5), line('l',pt(0,0),pt(2,0))],
      [dim('horizontalDist',['a','b'],10), dim('verticalDist',['a','b'],6), dim('diameter',['c'],14), dim('angle',['l'],90)]
    ) as [PointEntity, PointEntity, CircleEntity, LineEntity];
    near(b.position, pt(11,8)); expect(c.radius).toBe(7); near(l.p2,pt(0,2));
  });
  it('infers endpoint, direction, size and center constraints and skips previously added ones', () => {
    const doc = drawing([line('a',pt(0,0),pt(10,0)), line('b',pt(10,0),pt(10,10)), line('c',pt(1,3),pt(11,3)),
      circle('x',pt(3,5),2), circle('y',pt(3,5),2)]);
    const detected = autoConstrainEntities(doc, doc.entities.map(e => e.id));
    expect(new Set(detected.map(c => c.kind))).toEqual(new Set(['horizontal','vertical','parallel','perpendicular','coincident','concentric','equal']));
    expect(detected.find(c => c.kind === 'coincident')?.pointIndices).toEqual([1,0]);
    const constrained = { ...doc, constraints: detected };
    expect(autoConstrainEntities(constrained, doc.entities.map(e => e.id).reverse())).toEqual([]);
    expect(solveConstraints(constrained).iterations).toBe(0);
    expect(deleteConstraintsForEntities(constrained, ['a']).constraints?.some(c => c.entityIds.includes('a'))).toBe(false);
    expect(deleteConstraintsForEntities(constrained).constraints).toEqual([]);
  });
  it('binds endpoints, follows a moved line and keeps the label offset after a solver stretch', () => {
    const l = line('l',pt(1,2),pt(6,2));
    const d: DimensionEntity = { ...base, id: 'd', type: 'dimension', dimType: 'aligned', p1: pt(1.01,2), p2: l.p2, textPos: pt(3.505,5) };
    const bound = bindDimensionAssociations(d, drawing([l,d]), 0.02);
    expect(bound.assocRef1).toEqual({ entityId:'l', pointRole:'p1' });
    expect(bound.assocRef2).toEqual({ entityId:'l', pointRole:'p2' });
    const moved = syncAssociativeDimensions(drawing([line('l',pt(4,6),pt(9,6)), bound]));
    const attached = moved.entities[1] as DimensionEntity;
    near(attached.p1,pt(4,6)); near(attached.p2,pt(9,6)); near(attached.textPos,pt(6.5,9));
    const stretched = solveConstraints({ ...moved, constraints:[dim('distance',['l'],15)] }).doc.entities[1] as DimensionEntity;
    near(stretched.p2,pt(19,6)); near(stretched.textPos,pt(11.5,9));
  });
  it('rebuilds a hatch with a closed polyline exterior and a circular island', () => {
    const doc = drawing([{ ...base, id:'p', type:'polyline', closed:true, vertices:[pt(0,0),pt(10,0),pt(10,10),pt(0,10)] },
      circle('c',pt(3,4),2), { ...base, id:'h', type:'hatch', pattern:'SOLID', scale:1, angle:0, loops:[], associativeIds:['p','c'] }]);
    const updated = syncAssociativeHatches(doc);
    const h = updated.entities[2];
    if (h.type !== 'hatch') throw Error();
    expect(h.loops.length).toBe(2); near(h.loops[0][2],pt(10,10));
    h.loops[1].forEach(p => expect(dist(p, pt(3,4))).toBeCloseTo(2));
    expect(syncAssociativeHatches(updated)).toBe(updated);
  });
  it('resolves model references from a layout and isolates block-local geometry with the same ID', () => {
    const d: DimensionEntity = { ...base, id:'d',type:'dimension',dimType:'aligned',p1:pt(0,0),p2:pt(1,0),textPos:pt(0.5,1),
      assocRef1:{ entityId:'l',pointRole:'p1' }, assocRef2:{ entityId:'l',pointRole:'p2' } };
    const doc = drawing([line('l',pt(10,0),pt(15,0))]);
    doc.blocks.B = { name:'B', basePoint:pt(0,0), entities:[line('l',pt(2,0),pt(6,0)),d] };
    doc.layouts[0].paperEntities = [{ ...d, id:'paper-dim' }];
    const synced = syncAssociativeDimensions(doc);
    near((synced.blocks.B.entities[1] as DimensionEntity).p2,pt(6,0));
    near((synced.layouts[0].paperEntities![0] as DimensionEntity).p2,pt(15,0));
  });
});
