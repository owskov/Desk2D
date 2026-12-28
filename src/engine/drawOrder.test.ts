import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';
import { reorderEntities } from './drawOrder';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from '@core/commandDisplay';

// tastatur-valg-01: Front, Back, Above objects and Under objects (DRAWORDER), from the right-click menu and the Ribbon.
function plan(): CadDocument {
  const doc = createBlankDocument('DrawOrder', 'mm');
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'LOCKED', locked: true },
    { ...doc.layers[0], name: 'OFF_LAYER', visible: false },
  ];
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'b', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 } },
    { ...base, id: 'c', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
    { ...base, id: 'd', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 100, y: 60 } },
    { ...base, id: 'off', layer: 'OFF_LAYER', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 100, y: 80 } },
    { ...base, id: 'lock', layer: 'LOCKED', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 } },
  ] as CadEntity[];
  return doc;
}

const ids = (doc: CadDocument) => doc.entities.map((e) => e.id);
const apply = (doc: CadDocument, res: CommandActionResult) => (res.docPatch ? res.docPatch(doc) : doc);
const type = (state: ActiveCommandState, text: string, doc: CadDocument, prev?: Set<string>) =>
  handleCommandInput(state, text, doc, null, 2, prev);
const begin = (doc: CadDocument, sel: string[]) => startCommand('DRAWORDER', doc, new Set(sel));

describe('DRAWORDER Front / Back / Above objects / Under objects (tastatur-valg-01)', () => {
  it('moves the chosen objects and keeps their own order', () => {
    const list = plan().entities.slice(0, 4);
    const order = (place: 'front' | 'back' | 'above' | 'under', sel: string[], refs: string[] = []) =>
      reorderEntities(list, new Set(sel), place, new Set(refs)).map((e) => e.id);
    expect(order('front', ['b', 'a'])).toEqual(['c', 'd', 'a', 'b']);
    expect(order('back', ['d', 'c'])).toEqual(['c', 'd', 'a', 'b']);
    expect(order('above', ['a'], ['c'])).toEqual(['b', 'c', 'a', 'd']);
    expect(order('above', ['a'], ['b', 'c'])).toEqual(['b', 'c', 'a', 'd']);
    expect(order('under', ['d'], ['b', 'c'])).toEqual(['a', 'd', 'b', 'c']);
    // A reference that is itself chosen is ignored; no usable reference changes nothing.
    expect(order('above', ['a'], ['a'])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('offers the four choices with the selection, and answers F and B as before', () => {
    const doc = plan();
    const state = begin(doc, ['a']).nextState!;
    expect(state.options.map((o) => o.keyword)).toEqual(['F', 'B', 'A', 'U']);
    expect(ids(apply(doc, type(state, 'F', doc)))).toEqual(['b', 'c', 'd', 'off', 'lock', 'a']);
    const back = type(begin(doc, ['d']).nextState!, 'BACK', doc);
    expect(back.logs).toEqual(['DRAWORDER: Sent selected object(s) to back.']);
    expect(ids(apply(doc, back))[0]).toBe('d');
  });

  it('Above: click the objects to compare with, Enter puts the selection just on top of them', () => {
    const doc = plan();
    const above = type(begin(doc, ['a']).nextState!, 'A', doc).nextState!;
    expect(above).toMatchObject({ name: 'DRAWORDER', mode: 'ABOVE' });
    expect(isObjectPickStep(above)).toBe(true);
    const picked = handleCommandPoint(above, { x: 50, y: 40 }, doc, 2);
    expect(picked.nextState?.refIds).toEqual(['c']);
    expect(String(picked.logs?.[0])).toBe('DRAWORDER: 1 object to compare with. Click more, or press Enter.');
    const done = type(picked.nextState!, '', doc);
    expect(ids(apply(doc, done))).toEqual(['b', 'c', 'a', 'd', 'off', 'lock']);
    expect(done.pushUndo).toBe(true);
  });

  it('Under: a typed x,y, L and P work at the compare step too', () => {
    const doc = plan();
    const under = type(begin(doc, ['d']).nextState!, 'U', doc).nextState!;
    const byPoint = type(under, '50,20', doc);
    expect(byPoint.nextState?.refIds).toEqual(['b']);
    expect(ids(apply(doc, type(byPoint.nextState!, '', doc)))).toEqual(['a', 'd', 'b', 'c', 'off', 'lock']);
    // L is the newest visible object that is not chosen (the locked line may be compared with; it is not changed).
    expect(type(under, 'L', doc).nextState?.refIds).toEqual(['lock']);
    expect(type(under, 'P', doc, new Set(['a', 'd'])).nextState?.refIds).toEqual(['a']);
    expect(String(type(under, 'P', doc).logs?.[0])).toBe('DRAWORDER: There is no previous selection. Click the objects, or type L or ALL.');
  });

  it('Enter with nothing to compare with keeps asking; a click on a chosen or hidden object is refused', () => {
    const doc = plan();
    const above = type(begin(doc, ['a']).nextState!, 'A', doc).nextState!;
    const empty = type(above, '', doc);
    expect(empty.nextState).toBe(above);
    expect(empty.docPatch).toBeUndefined();
    expect(String(handleCommandPoint(above, { x: 50, y: 0 }, doc, 2).logs?.[0]))
      .toBe('DRAWORDER: That object is one of the selected objects. Click another object.');
    expect(String(handleCommandPoint(above, { x: 50, y: 80 }, doc, 2).logs?.[0]))
      .toBe('DRAWORDER: No object there. Click an object, or press Enter when done.');
  });

  it('verb-first: with nothing selected it asks for objects first, Enter then offers the choices', () => {
    const doc = plan();
    const pick = begin(doc, []).nextState!;
    expect(pick).toMatchObject({ name: 'DRAWORDER', mode: 'SELECT' });
    const one = handleCommandPoint(pick, { x: 50, y: 20 }, doc, 2);
    expect(one.nextState?.entityIds).toEqual(['b']);
    const choices = type(one.nextState!, '', doc);
    expect(choices.nextState).toMatchObject({ name: 'DRAWORDER', step: 0, entityIds: ['b'] });
  });

  it('the right-click items run as one line: DRAWORDER F, B, A or U', async () => {
    const { resolveCommandName } = await import('@core/commands');
    for (const word of ['F', 'B', 'A', 'U', 'FRONT', 'UNDER']) expect(resolveCommandName(`DRAWORDER ${word}`)).toBe('DRAWORDER');
    expect(resolveCommandName('DRAWORDER X')).toBeNull();
  });

  it('scripts keep their old answer without a selection', () => {
    const res = startCommand('DRAWORDER', plan(), new Set(), { fromScript: true });
    expect(res.nextState).toBeNull();
    expect(res.logs).toEqual(['DRAWORDER: Select objects first.']);
  });

  it('objects on locked layers are not moved, and the command says so', () => {
    const doc = plan();
    const all = begin(doc, ['lock']);
    expect(all.nextState).toBeNull();
    expect(String(all.logs?.[0])).toContain('LOCKED');
    const some = begin(doc, ['a', 'lock']);
    expect(some.nextState?.entityIds).toEqual(['a']);
    expect(String(some.logs?.[0])).toMatch(/locked/i);
  });

  it('prompts, choices and lines are shown in Danish', () => {
    const doc = plan();
    const state = begin(doc, ['a']).nextState!;
    expect(commandPrompt(state, 'da')).toBe('DRAWORDER Vælg, hvor de valgte objekter skal ligge [Forrest/Bagerst/Over objekter/Under objekter]:');
    expect(state.options.map((o) => commandOptionLabel(o.label, 'DRAWORDER', 'da'))).toEqual(['Forrest', 'Bagerst', 'Over objekter', 'Under objekter']);
    const above = type(state, 'A', doc).nextState!;
    const done = type(handleCommandPoint(above, { x: 50, y: 40 }, doc, 2).nextState!, '', doc);
    expect(commandHistoryLine(String(done.logs?.[0]), 'da')).toBe('DRAWORDER: De valgte objekter ligger nu oven på de objekter, du klikkede på.');
  });
});

describe('DRAWORDER is found by search and F1 (tastatur-valg-01)', () => {
  it('F1 functions and Help articles find it by everyday words', async () => {
    const i18n = await import('@core/i18n');
    await i18n.loadAppLanguage('da');
    await i18n.loadHelpLocale('da');
    const { getHelpFunctions, searchHelpFunctions } = await import('@core/helpButtons');
    const { searchHelpContent } = await import('@core/helpContent');
    const { COMMAND_CATALOG: COMMANDS } = await import('@core/commands');
    const best = (q: string, lang: 'en' | 'da') => {
      const ctx = { lang, showPreviewFeatures: false } as const;
      return searchHelpFunctions(q, getHelpFunctions(ctx), ctx).best?.fn.id;
    };
    expect(best('draw order', 'en')).toBe('DRAWORDER');
    expect(best('tegnerækkefølge', 'da')).toBe('DRAWORDER');
    for (const [q, lang] of [['send to back', 'en'], ['bring to front', 'en'], ['bagerst', 'da'], ['forrest', 'da']] as const) {
      const found = searchHelpContent(q, COMMANDS, false, lang);
      expect(found.articles.map((a) => a.id), q).toContain('editing-modifying');
    }
  });
});
