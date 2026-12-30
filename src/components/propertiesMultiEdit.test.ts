import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/types';
import type { CadDocument, CadEntity, CircleEntity, ParametricConstraint } from '@core/index';
import { isEntityLocked } from '@core/index';
import { lineEndAtLength, applyMultiEdit, countReverted, numberRuleError, sharedKindOf, sharedValue, VARIES } from './propertiesMultiEdit';
import { expectGrowth } from '../test-support/growth';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
const circle = (id: string, x: number, r: number, layer = '0'): CircleEntity => ({ ...base, layer, id, type: 'circle', center: { x, y: 0 }, radius: r });

function docWith(entities: CadEntity[], constraints: ParametricConstraint[] = []): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    layers: [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }],
    entities,
    constraints,
  };
}

const setRadius = (r: number) => (e: CadEntity): CadEntity =>
  (e.type === 'circle' || e.type === 'arc') && e.radius !== r ? { ...e, radius: r } : e;
const opts = (doc: CadDocument) => ({
  isLocked: (e: CadEntity) => isEntityLocked(e, doc),
  radiusOf: (e: CadEntity) => (e.type === 'circle' || e.type === 'arc' ? e.radius : undefined),
});

describe('Properties with several objects selected', () => {
  it('groups circles with arcs and texts with MTEXT, never unrelated types', () => {
    expect(sharedKindOf(['circle', 'arc'])).toBe('round');
    expect(sharedKindOf(['text', 'mtext'])).toBe('text');
    expect(sharedKindOf(['dimension'])).toBe('dimension');
    expect(sharedKindOf(['circle', 'line'])).toBeNull();
    expect(sharedKindOf(['line'])).toBeNull();
  });

  it('shows the shared value, or Varies when the objects differ', () => {
    expect(sharedValue([circle('a', 0, 4), circle('b', 20, 4)], (e) => e.radius * 2)).toBe(8);
    expect(sharedValue([circle('a', 0, 4), circle('b', 20, 5)], (e) => e.radius)).toBe(VARIES);
    // 2 × 0.1 + noise is still the same diameter
    expect(sharedValue([circle('a', 0, 0.1), circle('b', 20, 0.1 + 1e-15)], (e) => e.radius * 2)).toBe(0.2);
  });

  it('sets the radius of every selected circle in one new drawing and keeps the centres', () => {
    const doc = docWith([circle('a', 0, 4), circle('b', 20, 3), circle('c', 40, 4), circle('d', 60, 9)]);
    const res = applyMultiEdit(doc, new Set(['a', 'b', 'c']), setRadius(5.25), opts(doc));
    expect(res.changed).toBe(3);
    expect(res.doc).not.toBeNull();
    const out = res.doc!.entities as CircleEntity[];
    expect(out.map((e) => e.radius)).toEqual([5.25, 5.25, 5.25, 9]);
    expect(out.map((e) => e.center.x)).toEqual([0, 20, 40, 60]);
    expect(out[3]).toBe(doc.entities[3]);
  });

  it('skips objects on locked layers and counts them', () => {
    const doc = docWith([circle('a', 0, 4), circle('b', 20, 4, 'LOCKED')]);
    const res = applyMultiEdit(doc, new Set(['a', 'b']), setRadius(6), opts(doc));
    expect(res).toMatchObject({ changed: 1, locked: 1 });
    expect((res.doc!.entities[1] as CircleEntity).radius).toBe(4);
  });

  it('returns no drawing when every object already has the value (no Undo step)', () => {
    const doc = docWith([circle('a', 0, 4), circle('b', 20, 4)]);
    const res = applyMultiEdit(doc, new Set(['a', 'b']), setRadius(4), opts(doc));
    expect(res).toMatchObject({ doc: null, changed: 0, unchanged: 2 });
  });

  it('gives a fixed diameter rule the new value so the circle does not spring back', () => {
    const rule: ParametricConstraint = { id: 'r1', category: 'dimensional', kind: 'diameter', entityIds: ['a'], expression: '8', targetValue: 8 };
    const plain: ParametricConstraint = { id: 'r2', category: 'dimensional', kind: 'radius', entityIds: ['b'], targetValue: 4 };
    const doc = docWith([circle('a', 0, 4), circle('b', 20, 4)], [rule, plain]);
    const res = applyMultiEdit(doc, new Set(['a', 'b']), setRadius(5.25), opts(doc));
    expect(res.changed).toBe(2);
    expect(res.rulesUpdated).toBe(2);
    const [r1, r2] = res.doc!.constraints!;
    expect(r1).toMatchObject({ expression: '10.5', targetValue: 10.5 });
    expect(r2).toMatchObject({ targetValue: 5.25 });
    expect(r2.expression).toBeUndefined();
  });

  it('leaves a circle whose diameter is set by a variable or formula unchanged and says so', () => {
    const byVar: ParametricConstraint = { id: 'r1', category: 'dimensional', kind: 'diameter', entityIds: ['a'], parameterName: 'D' };
    const byFormula: ParametricConstraint = { id: 'r2', category: 'dimensional', kind: 'radius', entityIds: ['b'], expression: 'D/2' };
    const doc = docWith([circle('a', 0, 4), circle('b', 20, 4), circle('c', 40, 4)], [byVar, byFormula]);
    const res = applyMultiEdit(doc, new Set(['a', 'b', 'c']), setRadius(6), opts(doc));
    expect(res).toMatchObject({ changed: 1, driven: 2, rulesUpdated: 0 });
    expect(res.doc!.constraints).toEqual([byVar, byFormula]);
    expect((res.doc!.entities as CircleEntity[]).map((e) => e.radius)).toEqual([4, 4, 6]);
  });

  it('counts objects that a rule changed back after the commit', () => {
    const doc = docWith([circle('a', 0, 6), circle('b', 20, 4)]);
    expect(countReverted(doc, new Set(['a', 'b']), setRadius(6))).toBe(1);
  });

  it('edits the objects of the active layout, not Model Space', () => {
    const doc0 = docWith([circle('m', 0, 4)]);
    const doc: CadDocument = {
      ...doc0,
      layouts: [{ ...(doc0.layouts?.[0] ?? ({} as never)), id: 'L1', name: 'Sheet', paperEntities: [circle('p', 0, 4)] } as never],
      activeSpace: 'L1',
    };
    const res = applyMultiEdit(doc, new Set(['p', 'm']), setRadius(7), opts(doc));
    expect(res.changed).toBe(1);
    expect((res.doc!.entities[0] as CircleEntity).radius).toBe(4);
    expect((res.doc!.layouts![0].paperEntities![0] as CircleEntity).radius).toBe(7);
  });

  it('rejects 0, negative values and a precision that is not 0–8 with a reason', () => {
    expect(numberRuleError('positive', 0)).toMatch(/greater than 0/);
    expect(numberRuleError('positive', -2)).toMatch(/greater than 0/);
    expect(numberRuleError('nonNegative', -1)).toMatch(/negative/);
    expect(numberRuleError('nonZero', 0)).toMatch(/cannot be 0/);
    expect(numberRuleError('precision', 2.5)).toMatch(/whole number/);
    expect(numberRuleError('precision', 9)).toMatch(/whole number/);
    expect(numberRuleError('precision', 3)).toBeNull();
    expect(numberRuleError('positive', 0.5)).toBeNull();
  });

  it('changes 5,000 circles quickly (linear scaling)', () => {
    const make = (n: number) => {
      const many = Array.from({ length: n }, (_, i) => circle(`c${i}`, i * 10, 4));
      const doc = docWith(many);
      const ids = new Set(many.map((e) => e.id));
      return { many, doc, ids };
    };
    const small = make(1250);
    const big = make(5000);
    expectGrowth({
      label: 'propertiesMultiEdit sharedValue + applyMultiEdit (1.25k -> 5k circles)',
      sizes: [1250, 5000],
      prepare: (n) => (n === 1250 ? small : big),
      measure: ({ many, doc, ids }) => ({
        shared: sharedValue(many, (e) => e.radius),
        res: applyMultiEdit(doc, ids, setRadius(5), opts(doc)),
      }),
      check: ({ shared, res }, n) => {
        expect(shared).toBe(4);
        expect(res.changed).toBe(n);
      },
    });
  });
});

it('length edits keep the line start and direction and reject collapse or overflow', () => {
  const line = { p1: { x: 1, y: 3 }, p2: { x: -2, y: 7 } };
  expect(lineEndAtLength(line, 10)).toEqual({ x: -5, y: 11 });
  expect(lineEndAtLength(line, 0.3125)).toEqual({ x: 0.8125, y: 3.25 });
  expect(lineEndAtLength(line, 5)).toBe(line.p2);
  for (const length of [0, -5, NaN, Infinity]) expect(lineEndAtLength(line, length)).toBeNull();
  expect(lineEndAtLength({ ...line, p2: line.p1 }, 5)).toBeNull();
});
