import { describe, expect, it } from 'vitest';
import { cloneEntitySetWithRemap, createBlankDocument, makeBaseProps, translateEntity, type CadDocument, type CadEntity } from '@core/index';
import { groupInfoOf, groupMemberCounts, groupName, pastedGroupInfo, renameGroup, tidyGroups } from './drawingGroups';
import { parseDxfWithStats } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { parseDwg, writeDwgR2000 } from '@dwg/index';

// gruppe-navn-01: after an edit a group with one object or none left is removed (point 3); copies get free names and
// names survive F2D, DXF and DWG (point 4).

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

/** Copy objects the way COPY, MIRROR, ARRAY and paste do (fresh ids and groups), moved up by `dy`. */
function copy(doc: CadDocument, picked: string[], dy = 100): CadDocument {
  const copies = cloneEntitySetWithRemap(doc.entities.filter((e) => picked.includes(e.id)), (e) => translateEntity(e, 0, dy));
  return { ...doc, entities: [...doc.entities, ...copies] };
}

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

describe('copies get free names (point 4)', () => {
  it('COPY, MIRROR and ARRAY name each copy after its group', () => {
    const doc = plan();
    let next = tidyGroups(doc, copy(doc, ['a', 'b'])).doc;
    const names = () => Object.values(next.groups ?? {}).map((g) => g.name);
    expect(names()).toEqual(['Sofa', 'Bord', 'Sofa (2)']);
    // An array of three: every copy its own name, no duplicates.
    const before = next;
    for (const dy of [200, 300, 400]) next = copy(next, ['a', 'b'], dy);
    next = tidyGroups(before, next).doc;
    expect(names()).toEqual(['Sofa', 'Bord', 'Sofa (2)', 'Sofa (3)', 'Sofa (4)', 'Sofa (5)']);
    expect(new Set(names()).size).toBe(names().length);
  });

  it('a numbered group copies to the next number', () => {
    const doc = renameGroup(plan(), 'g1', 'Gruppe 1');
    const next = tidyGroups(doc, copy(doc, ['a', 'b'])).doc;
    expect(Object.values(next.groups ?? {}).map((g) => g.name)).toEqual(['Gruppe 1', 'Bord', 'Gruppe 2']);
  });

  it('a copy of one object of a group is an ordinary object', () => {
    const doc = plan();
    const { doc: next, dissolved } = tidyGroups(doc, copy(doc, ['a']));
    expect(dissolved).toEqual([]);
    expect(next.entities.at(-1)!.groupId).toBeUndefined();
    expect(Object.keys(next.groups ?? {})).toEqual(['g1', 'g2']);
  });

  it('paste into another drawing keeps the name, or the next free one', () => {
    const source = plan();
    const picked = source.entities.filter((e) => e.groupId === 'g1');
    const clipboard = { entities: picked, groups: groupInfoOf(source, picked) };
    expect(clipboard.groups).toEqual({ g1: { name: 'Sofa' } });
    const paste = (target: CadDocument) => {
      const idMap = new Map<string, string>();
      const pasted = cloneEntitySetWithRemap(clipboard.entities, (e) => ({ ...e }), undefined, idMap);
      const next = { ...target, entities: [...target.entities, ...pasted], groups: { ...(target.groups ?? {}), ...pastedGroupInfo(clipboard.entities, pasted, idMap, clipboard.groups) } };
      return tidyGroups(target, next).doc;
    };
    const empty = createBlankDocument();
    expect(Object.values(paste(empty).groups ?? {}).map((g) => g.name)).toEqual(['Sofa']);
    const hasSofa = plan();
    expect(Object.values(paste(hasSofa).groups ?? {}).map((g) => g.name)).toEqual(['Sofa', 'Bord', 'Sofa (2)']);
  });

  it('a block made of a group and exploded again gets the group name back', () => {
    const doc = plan();
    // BLOCK: the objects go into the definition (as copies), the drawing keeps an insert.
    const def = cloneEntitySetWithRemap(doc.entities.filter((e) => e.groupId === 'g1'), (e) => ({ ...e }));
    const blocked: CadDocument = { ...without(doc, 'a', 'b'), blocks: { ...doc.blocks, SOFA: { name: 'SOFA', basePoint: { x: 0, y: 0 }, entities: def } as never } };
    const afterBlock = tidyGroups(doc, blocked).doc;
    expect(afterBlock.groups?.g1).toEqual({ name: 'Sofa' });
    // EXPLODE: the definition's objects come back as copies.
    const exploded = { ...afterBlock, entities: [...afterBlock.entities, ...cloneEntitySetWithRemap(def, (e) => ({ ...e }))] };
    const back = tidyGroups(afterBlock, exploded).doc;
    expect(Object.entries(back.groups ?? {}).filter(([gid]) => groupMemberCounts(back).has(gid)).map(([, g]) => g.name)).toEqual(['Bord', 'Sofa']);
  });
});

describe('names survive F2D, DXF and DWG (point 4)', () => {
  const named = () => {
    const doc = plan();
    return renameGroup(doc, 'g2', 'Spisebord æøå 2. sal');
  };
  const shownNames = (doc: CadDocument) => [...groupMemberCounts(doc).keys()].map((gid) => groupName(doc, gid)).sort();

  it('F2D', () => {
    expect(shownNames(deserializeProject(serializeProject(named())))).toEqual(['Sofa', 'Spisebord æøå 2. sal'].sort());
  });

  it('DXF, also a file from another program', () => {
    const doc = named();
    const once = parseDxfWithStats(writeDxf(doc), 'plan').doc;
    expect(shownNames(once)).toEqual(['Sofa', 'Spisebord æøå 2. sal'].sort());
    expect(shownNames(parseDxfWithStats(writeDxf(once), 'plan').doc)).toEqual(shownNames(once));
  });

  it('DWG', async () => {
    const once = (await parseDwg(writeDwgR2000(named()), 'plan.dwg')).doc;
    expect(shownNames(once)).toEqual(['Sofa', 'Spisebord æøå 2. sal'].sort());
  });
});
