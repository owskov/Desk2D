import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, translateEntity, type CadDocument, type CadEntity } from '@core/index';
import { groupMemberCounts, groupName, tidyGroups } from './drawingGroups';

// gruppe-navn-01: after an edit a group with one object or none left is removed (point 3).

const line = (doc: CadDocument, id: string, y: number, groupId?: string): CadEntity =>
  ({ ...makeBaseProps(doc), id, type: 'line', p1: { x: 0, y }, p2: { x: 10, y }, ...(groupId ? { groupId } : {}) }) as CadEntity;

/** A plan with the groups "Sofa" (2 lines) and "Bord" (2 lines), and a loose line. */
function plan(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [line(doc, 'a', 0, 'g1'), line(doc, 'b', 5, 'g1'), line(doc, 'c', 10, 'g2'), line(doc, 'd', 15, 'g2'), line(doc, 'e', 20)];
  doc.groups = { g1: { name: 'Sofa' }, g2: { name: 'Bord' } };
  return doc;
}

const without = (doc: CadDocument, ...gone: string[]): CadDocument => ({ ...doc, entities: doc.entities.filter((e) => !gone.includes(e.id)) });

describe('a group with one object or none left is removed (point 3)', () => {
  it('keeps the group when one of several objects is moved or erased', () => {
    const doc = plan();
    doc.entities.push(line(doc, 'f', 25, 'g1'));
    const moved = { ...doc, entities: doc.entities.map((e) => (e.id === 'a' ? translateEntity(e, 50, 0) : e)) };
    expect(tidyGroups(doc, moved).doc).toBe(moved);
    const erased = tidyGroups(doc, without(doc, 'a'));
    expect(erased.dissolved).toEqual([]);
    expect(groupMemberCounts(erased.doc).get('g1')).toBe(2);
    expect(groupName(erased.doc, 'g1')).toBe('Sofa');
  });

  it('removes the group when one object is left, and keeps that object as it was', () => {
    const doc = plan();
    const { doc: next, dissolved } = tidyGroups(doc, without(doc, 'a'));
    expect(dissolved).toEqual(['Sofa']);
    const b = next.entities.find((e) => e.id === 'b')!;
    expect(b.groupId).toBeUndefined();
    expect({ ...b }).toEqual(expect.objectContaining({ id: 'b', type: 'line', layer: doc.entities[1].layer }));
    expect(next.groups).toEqual({ g2: { name: 'Bord' } });
    // Undo is the drawing before: its group is untouched.
    expect(doc.groups?.g1).toEqual({ name: 'Sofa' });
    expect(doc.entities[1].groupId).toBe('g1');
  });

  it('removes the group when none is left, without a word (its objects were erased on purpose)', () => {
    const doc = plan();
    const { doc: next, dissolved } = tidyGroups(doc, without(doc, 'c', 'd'));
    expect(dissolved).toEqual([]);
    expect(Object.keys(next.groups ?? {})).toEqual(['g1']);
  });

  it('never touches a drawing without groups', () => {
    const doc = createBlankDocument();
    doc.entities = [line(doc, 'a', 0)];
    const next = { ...doc, entities: [...doc.entities, line(doc, 'b', 1)] };
    expect(tidyGroups(doc, next).doc).toBe(next);
  });
});
