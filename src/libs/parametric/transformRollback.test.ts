import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LineEntity, type ParametricConstraint } from '../core/index';
import { runCadScript } from '../scripting/scriptRunner';
import { planMinimalAutoConstraints } from './autoConstrain';

function shape(kind: 'rectangle' | 'parallel' | 'equal') {
  const d = createBlankDocument('Plate', 'mm');
  const line = (id: string, x: number, y: number, u: number, v: number): LineEntity =>
    ({ ...makeBaseProps(d), type: 'line', id, p1: { x, y }, p2: { x: u, y: v } });
  const length = (id: string, value = 200): ParametricConstraint => ({
    id: 'length-' + id, category: 'dimensional', kind: 'distance', entityIds: [id], pointIndices: [0, 1],
    targetValue: value, expression: String(value),
  });
  const bottom = line('b', 0, 0, 200, 0);
  if (kind === 'equal') {
    d.entities = [bottom, line('t', 0, 50, 200, 50)];
    d.constraints = [{ id: 'eq', category: 'geometric', kind: 'equal', entityIds: ['b', 't'] }, length('b'), length('t')];
  } else {
    d.entities = [bottom, line('r', 200, 0, 200, 100), line('t', 200, 100, 0, 100), line('l', 0, 100, 0, 0)];
    d.constraints = planMinimalAutoConstraints(d, ['b', 'r', 't', 'l']).candidates;
    if (kind === 'parallel') d.constraints.push({ id: 'par', category: 'geometric', kind: 'parallel', entityIds: ['b', 't'] });
    d.constraints.push(length('b'));
    if (kind !== 'parallel') d.constraints.push(length('t'));
    d.constraints.push(length('r', 100));
  }
  return d;
}

function edit(doc: CadDocument, ids: string[], command: string) {
  return runCadScript(command + '\n', doc, undefined, undefined, ids);
}

describe('Transforming constrained geometry', () => {
  it.each([
    ['rectangle', ['b'], 'SCALE 0,0 2'],
    ['equal', ['b'], 'SCALE 0,0 2'],
    ['parallel', ['b'], 'ROTATE 0,0 90'],
    ['rectangle', ['b', 'r'], 'ROTATE 0,0 90'],
    ['rectangle', ['b'], 'ALIGN 0,0 0,0 200,0 400,0 Y'],
  ] as const)('rejects an impossible %s edit of %j with %s', (kind, ids, command) => {
    const doc = shape(kind);
    const result = edit(doc, [...ids], command);
    expect(result.doc.entities).toEqual(doc.entities);
    expect(result.doc.constraints).toEqual(doc.constraints);
    expect(result.logs.join(' ')).toContain('Edit rejected');
  });

  it.each([
    ['ROTATE 0,0 R 10 100', 200],
    ['ROTATE 0,0 45', Math.sqrt(20000)],
    ['MIRROR 130,0 130,60 Y', 0],
    ['ALIGN 0,0 0,0 200,0 0,200 N', 200],
    ['SCALE 0,0 2', 0],
  ] as const)('keeps the locked outline together during %s and transforms the independent outline', (command, y) => {
    const d = shape('rectangle');
    const other = shape('rectangle');
    d.constraints!.push({ id: 'lock', category: 'geometric', kind: 'fix', entityIds: ['l'] });
    d.entities.push(...other.entities.map(e => ({ ...e, id: 'other-' + e.id })));
    d.constraints!.push(...other.constraints!.map(c => ({ ...c, id: 'other-' + c.id, entityIds: c.entityIds.map(id => 'other-' + id) })));
    const result = edit(d, d.entities.map(e => e.id), command);
    expect(result.doc.entities.slice(0, 4)).toEqual(d.entities.slice(0, 4));
    const moved = result.doc.entities[4] as LineEntity;
    expect(moved.p2.y).toBeCloseTo(y);
    expect(moved).not.toEqual(d.entities[4]);
    expect(result.doc.constraints?.filter(c => !c.id.startsWith('other-'))).toEqual(d.constraints!.filter(c => !c.id.startsWith('other-')));
    expect(result.logs.join(' ')).toContain('Fix');
  });
});
