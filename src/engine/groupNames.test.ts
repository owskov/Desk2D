import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveCommandName } from '@core/index';
import type { CadDocument, CadEntity } from '@core/types';
import { checkGroupName, groupMemberCounts, groupName, nextFreeGroupName } from '@core/drawingGroups';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

// gruppe-navn-01 (K4, finde-ux-20261224-2139): a group can get a name and be found again.

const line = (doc: CadDocument, y: number, x = 0): CadEntity => ({ ...makeBaseProps(doc), type: 'line', p1: { x, y }, p2: { x: x + 60, y } }) as CadEntity;

function drawing(n = 4): CadDocument {
  const doc = createBlankDocument();
  doc.entities = Array.from({ length: n }, (_, i) => line(doc, i * 20));
  return doc;
}

const ids = (doc: CadDocument, ...at: number[]) => new Set(at.map((i) => doc.entities[i].id));

function group(doc: CadDocument, at: number[], name?: string): { doc: CadDocument; logs: string[] } {
  const res = startCommand('GROUP', doc, ids(doc, ...at), name ? { groupName: name } : undefined);
  return { doc: res.docPatch ? res.docPatch(doc) : doc, logs: res.logs ?? [] };
}

describe('GROUP gives the group a name (point 1)', () => {
  beforeAll(async () => { await loadAppLanguage('da'); });
  it('groups with one press and numbers a group without a typed name', () => {
    let doc = drawing();
    const first = group(doc, [0, 1]);
    doc = first.doc;
    const gid = doc.entities[0].groupId!;
    expect(gid).toBeTruthy();
    expect(groupName(doc, gid)).toBe('Group 1');
    expect(first.logs[0]).toBe('GROUP: Grouped 2 objects as "Group 1".');
    expect(first.logs[1]).toMatch(/Properties.*GROUP and the name/);
    doc = group(doc, [2, 3]).doc;
    expect(groupName(doc, doc.entities[2].groupId!)).toBe('Group 2');
  });

  it('takes the name typed after GROUP, as written', () => {
    expect(resolveCommandName('GROUP Sofa')).toBe('GROUP');
    expect(resolveCommandName('group Living room')).toBe('GROUP');
    expect(resolveCommandName('G BANHEIRO')).toBe('GROUP');
    const { doc, logs } = group(drawing(), [0, 1], 'Banheiro 2');
    expect(groupName(doc, doc.entities[0].groupId!)).toBe('Banheiro 2');
    expect(logs).toEqual(['GROUP: Grouped 2 objects as "Banheiro 2".']);
  });

  it('keeps the typed name while the objects are picked (command first)', () => {
    const doc = drawing();
    let res = startCommand('GROUP', doc, new Set(), { groupName: 'Sofa' });
    expect(res.nextState?.mode).toBe('SELECT');
    expect(res.logs).toEqual(['GROUP: The new group will be named "Sofa".']);
    for (const i of [0, 1]) res = handleCommandPoint(res.nextState!, { x: 30, y: i * 20 }, doc, 0.5);
    res = handleCommandInput(res.nextState!, '', doc, null, 0);
    const next = res.docPatch!(doc);
    expect(groupName(next, next.entities[0].groupId!)).toBe('Sofa');
    expect(next.entities[1].groupId).toBe(next.entities[0].groupId);
  });

  it('explains a taken or unusable name and changes nothing', () => {
    const named = group(drawing(), [0, 1], 'Sofa').doc;
    for (const [typed, line] of [
      ['sofa', 'GROUP: There is already a group named "Sofa". Nothing was changed. Type another name.'],
      ['a/b', 'GROUP: A group name cannot start with * or contain these characters: /. Nothing was changed.'],
      ['*A1', 'GROUP: A group name cannot start with * or contain these characters: *. Nothing was changed.'],
      ['x'.repeat(256), 'GROUP: A group name can have at most 255 characters. Nothing was changed.'],
    ] as const) {
      const res = startCommand('GROUP', named, ids(named, 2, 3), { groupName: typed });
      expect(res.docPatch, typed).toBeUndefined();
      expect(res.pushUndo, typed).toBeFalsy();
      expect(res.logs, typed).toEqual([line]);
    }
    expect(checkGroupName(named, '  ')).toEqual({ kind: 'empty' });
  });

  it('renames the selected group instead of making a new one', () => {
    let doc = group(drawing(), [0, 1]).doc;
    const gid = doc.entities[0].groupId!;
    const again = startCommand('GROUP', doc, ids(doc, 0, 1));
    expect(again.docPatch).toBeUndefined();
    expect(again.logs?.[0]).toContain('already the group "Group 1"');
    const res = startCommand('GROUP', doc, ids(doc, 0, 1), { groupName: 'Kitchen table' });
    doc = res.docPatch!(doc);
    expect(doc.entities[0].groupId).toBe(gid);
    expect(groupName(doc, gid)).toBe('Kitchen table');
    expect(res.logs).toEqual(['GROUP: Renamed the group "Group 1" to "Kitchen table".']);
    // The same name, in another letter case, is the group's own name.
    expect(checkGroupName(doc, 'KITCHEN TABLE', gid)).toBeNull();
  });

  it('shows the new lines in Danish with the name as written', () => {
    expect(commandHistoryLine('GROUP: Grouped 2 objects as "Group 1".', 'da')).toBe('GROUP: Grupperede 2 objekter som "Group 1".');
    expect(commandHistoryLine('GROUP: Renamed the group "Sofa" to "Bord".', 'da')).toBe('GROUP: Omdøbte gruppen "Sofa" til "Bord".');
  });
});

describe('names of copies (point 4)', () => {
  it('counts up a trailing number, else adds (2)', () => {
    const used = new Set(['SOFA', 'SOFA (2)', 'CHAIR 1', 'GROUP 3']);
    expect(nextFreeGroupName('Sofa', used)).toBe('Sofa (3)');
    expect(nextFreeGroupName('Sofa (2)', used)).toBe('Sofa (3)');
    expect(nextFreeGroupName('Chair 1', used)).toBe('Chair 2');
    expect(nextFreeGroupName('Group 3', used)).toBe('Group 4');
    expect(nextFreeGroupName('Table', used)).toBe('Table');
  });

  it('counts the objects of each group in model space and on sheets', () => {
    const doc = group(drawing(), [0, 1, 2]).doc;
    expect([...groupMemberCounts(doc).values()]).toEqual([3]);
  });
});
