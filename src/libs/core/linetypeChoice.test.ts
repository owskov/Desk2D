import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveCommandName, type CadDocument, type LineEntity } from '@core/index';
import {
  applyLinetypeToSelection,
  LINETYPE_CHOICES,
  linetypeChoiceState,
  linetypeLabel,
  linetypeSolidReason,
  linetypeOwnName,
  withCurrentLinetype,
} from './linetypeChoice';
import { currentLinetypeOf } from './entityOps';
import { startCommand } from '../../engine/commandRunner';

function line(doc: CadDocument, id: string, x2: number, layer = '0'): LineEntity {
  return { ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: 0, y: 0 }, p2: { x: x2, y: 0 } };
}

function docWith(...lines: ((d: CadDocument) => LineEntity)[]): CadDocument {
  const doc = createBlankDocument();
  doc.layers.push({ name: 'LOCKED', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
  return { ...doc, entities: lines.map((f) => f(doc)) };
}

describe('linetype choice (stregtype-indgang-01)', () => {
  it('lists the usual choice first and gives every built-in linetype a plain name', () => {
    expect(LINETYPE_CHOICES[0]).toBe('BYLAYER');
    expect(LINETYPE_CHOICES).toContain('DASHED');
    expect(linetypeLabel('DOT')).toBe('Dotted');
    expect(linetypeLabel('HIDDEN')).toBe('Hidden edge');
    expect(linetypeLabel('CENTER')).toBe('Centerline');
    for (const lt of LINETYPE_CHOICES) expect(linetypeLabel(lt)).not.toBe(lt);
  });

  it('with nothing selected the choice is for the next lines, and new lines get it', () => {
    const doc = docWith();
    expect(linetypeChoiceState(doc, new Set())).toEqual({ target: 'next', count: 0, locked: 0, value: 'BYLAYER' });
    const dashed = withCurrentLinetype(doc, 'DASHED');
    expect(dashed.settings.currentLinetype).toBe('DASHED');
    expect(linetypeChoiceState(dashed, new Set()).value).toBe('DASHED');
    expect(makeBaseProps(dashed).linetype).toBe('DASHED');
    // ByLayer clears the setting, so a drawing saved after it is the same as before.
    const back = withCurrentLinetype(dashed, 'BYLAYER');
    expect('currentLinetype' in back.settings).toBe(false);
    expect(makeBaseProps(back).linetype).toBe('BYLAYER');
  });

  it('ignores an unknown saved current linetype', () => {
    const doc = docWith();
    expect(currentLinetypeOf({ currentLinetype: 'NOPE' as never })).toBe('BYLAYER');
    expect(makeBaseProps({ ...doc, settings: { ...doc.settings, currentLinetype: 'NOPE' as never } }).linetype).toBe('BYLAYER');
  });

  it('with objects selected it changes them, leaves locked ones and reports what changed', () => {
    const doc = docWith((d) => line(d, 'a', 100), (d) => line(d, 'b', 100), (d) => line(d, 'c', 100, 'LOCKED'));
    const ids = new Set(['a', 'c']);
    expect(linetypeChoiceState(doc, ids)).toEqual({ target: 'selection', count: 1, locked: 1, value: 'BYLAYER' });
    const { doc: next, changedIds } = applyLinetypeToSelection(doc, ids, 'DASHED');
    expect(changedIds).toEqual(['a']);
    const byId = new Map(next.entities.map((e) => [e.id, e.linetype]));
    expect(byId.get('a')).toBe('DASHED');
    expect(byId.get('b')).toBe('BYLAYER');
    expect(byId.get('c')).toBe('BYLAYER');
    expect(linetypeChoiceState(next, new Set(['a', 'b'])).value).toBe('VARIES');
  });

  it('returns the same drawing when nothing would change', () => {
    const doc = docWith((d) => line(d, 'a', 100));
    const res = applyLinetypeToSelection(doc, new Set(['a']), 'BYLAYER');
    expect(res.changedIds).toEqual([]);
    expect(res.doc).toBe(doc);
  });

  it('drops a file linetype name that no longer matches the chosen linetype', () => {
    const doc = docWith((d) => ({ ...line(d, 'a', 100), linetype: 'DASHED', linetypeName: 'DASHED_X' }));
    const keep = applyLinetypeToSelection(doc, new Set(['a']), 'DOT').doc.entities[0];
    expect(keep.linetype).toBe('DOT');
    expect(keep.linetypeName).toBeUndefined();
  });

  it('explains when a dashed line would look solid, without changing the scale', () => {
    const doc = docWith((d) => ({ ...line(d, 'long', 1000), linetype: 'DASHED' }), (d) => ({ ...line(d, 'tiny', 0.5), linetype: 'DASHED' }));
    expect(linetypeSolidReason(doc, ['long'], 2)).toBeNull();
    expect(linetypeSolidReason(doc, ['long'], 0.5)).toBe('fine');
    expect(linetypeSolidReason(doc, ['tiny', 'long'], 0.5)).toBe('short');
    expect(linetypeSolidReason(doc, ['tiny'], 2)).toBe('short');
    expect(linetypeSolidReason(doc, [], 1)).toBeNull();
    expect(doc.settings.ltscale).toBe(createBlankDocument().settings.ltscale);
  });

  it('LINETYPE, LT and LTYPE open the same Ribbon choice', () => {
    for (const word of ['LINETYPE', 'LT', 'LTYPE', 'lt']) expect(resolveCommandName(word)).toBe('LINETYPE');
    const res = startCommand('LINETYPE', docWith(), new Set());
    expect(res.togglePanel).toBe('linetype');
    expect(res.nextState).toBeNull();
  });
  it('shows a file linetype by its own name only while it still is that linetype', () => {
    expect(linetypeOwnName('DASHED', 'DASHED_X')).toBe('DASHED_X');
    expect(linetypeOwnName('DASHED', undefined)).toBeUndefined();
    expect(linetypeOwnName('DASHED', 'DASHED')).toBeUndefined();
    // Changed to another linetype since: the old file name no longer applies.
    expect(linetypeOwnName('DOT', 'DASHED_X')).toBeUndefined();
    expect(linetypeOwnName('BYLAYER', 'DASHED_X')).toBeUndefined();
  });
});
