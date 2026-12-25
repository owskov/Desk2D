import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity, InsertEntity } from './index';
import { commandHistoryLine } from './commandDisplay';
import { loadAppLanguage } from './i18n';
import { attributeKey, createBlankDocument, findAndReplaceText, findReplaceHistoryLines, makeBaseProps, mtextVisibleSegments, searchText } from './index';
import { findTextMatches, replaceAllTextMatches, replaceSingleTextMatch } from '../../components/Wave1ToolPanels';

/**
 * find-erstat-alt-01 (finding O4): Find & Replace in the panel (Ribbon, Ctrl+F and the FIND command all open it) and
 * the core `findAndReplaceText`. Facit for the drawing below:
 *  - "Rev A" is shown 6 times: TEXT in model, TEXT on the locked layer, MTEXT, the REV attribute of the title block in
 *    the layout, a TEXT in the layout and the second POS attribute of a block with the same tag twice.
 *  - The locked one is never changed, so Replace All changes 5 and skips 1.
 */

// The key of the second field named POS in one block (see attributeKey).
const POS2 = attributeKey('POS', 2);

const T = (doc: CadDocument, id: string, text: string, layer = '0'): CadEntity => ({
  ...makeBaseProps(doc), id, layer, type: 'text', position: { x: 0, y: 0 }, text, height: 2.5, rotation: 0, align: 'left',
});

function drawing(): CadDocument {
  const doc = createBlankDocument('Find');
  doc.layers = [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }];
  doc.blocks = {
    ...doc.blocks,
    TB: {
      name: 'TB', basePoint: { x: 0, y: 0 }, entities: [],
      attDefs: [{ tag: 'REV', prompt: 'Revision', defaultValue: '-', position: { x: 0, y: 0 }, height: 2.5 }],
    },
    TWIN: {
      name: 'TWIN', basePoint: { x: 0, y: 0 }, entities: [],
      attDefs: [
        { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: 2 }, height: 2.5 },
        { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: -2 }, height: 2.5 },
      ],
    },
  } as CadDocument['blocks'];
  const ins = (id: string, blockName: string, attributes: Record<string, string>, layer = '0'): InsertEntity => ({
    ...makeBaseProps(doc), id, layer, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes,
  } as InsertEntity);
  doc.entities = [
    T(doc, 'model', 'Rev A'),
    T(doc, 'locked', 'Rev A', 'LOCKED'),
    { ...makeBaseProps(doc), id: 'mt', type: 'mtext', position: { x: 0, y: 10 }, text: '{\\fArial|b1;Rev A}\\PNote P', height: 2.5, width: 50, rotation: 0, lineSpacing: 1.35 },
    ins('twin', 'TWIN', { POS: 'Rev B', [POS2]: 'Rev A' }),
  ];
  doc.layouts = doc.layouts.map((l, i) => (i === 0
    ? { ...l, paperEntities: [ins('tb', 'TB', { REV: 'Rev A' }), T(doc, 'sheet', 'Rev A')] }
    : l));
  return doc;
}

const paper = (doc: CadDocument) => doc.layouts[0].paperEntities ?? [];
const byId = (doc: CadDocument, id: string) => [...doc.entities, ...paper(doc)].find((e) => e.id === id);
const textOf = (doc: CadDocument, id: string) => {
  const e = byId(doc, id);
  return e && 'text' in e ? e.text : undefined;
};
const attrOf = (doc: CadDocument, id: string, key: string) => (byId(doc, id) as InsertEntity | undefined)?.attributes?.[key];

describe('Find & Replace covers attributes and layouts, keeps locked layers and uses the text as typed (O4)', () => {
  it('1. finds and replaces attributes per copy and text on a layout, only the right one of two same-name fields', () => {
    const doc = drawing();
    const found = findTextMatches(doc, 'Rev A', true);
    expect(found.map((m) => m.entityId).sort()).toEqual(['locked', 'model', 'mt', 'sheet', 'tb', 'twin'].sort());
    const all = replaceAllTextMatches(doc, 'Rev A', 'Rev B', true).doc;
    expect(attrOf(all, 'tb', 'REV')).toBe('Rev B');
    expect(textOf(all, 'sheet')).toBe('Rev B');
    expect(attrOf(all, 'twin', 'POS')).toBe('Rev B');
    expect(attrOf(all, 'twin', POS2)).toBe('Rev B');

    const second = findTextMatches(doc, 'Rev A', true).find((m) => m.entityId === 'twin')!;
    const one = replaceSingleTextMatch(doc, second, 'Rev C').doc;
    expect(attrOf(one, 'twin', 'POS')).toBe('Rev B');
    expect(attrOf(one, 'twin', POS2)).toBe('Rev C');
  });

  it('2. never changes text on a locked layer', () => {
    const doc = drawing();
    const all = replaceAllTextMatches(doc, 'Rev A', 'Rev B', true);
    expect(textOf(all.doc, 'locked')).toBe('Rev A');
    const lockedMatch = findTextMatches(doc, 'Rev A', true).find((m) => m.entityId === 'locked')!;
    expect(replaceSingleTextMatch(doc, lockedMatch, 'Rev B').changed).toBe(false);
    expect(textOf(findAndReplaceText(doc, 'Rev A', 'Rev B', true).doc, 'locked')).toBe('Rev A');
  });

  it('3. uses the replacement as typed and keeps MTEXT format codes', () => {
    const doc = drawing();
    const dollar = findAndReplaceText(doc, 'Rev A', 'US$$ $&', true).doc;
    expect(textOf(dollar, 'model')).toBe('US$$ $&');
    const panel = replaceAllTextMatches(doc, 'Rev A', 'US$$ $&', true).doc;
    expect(textOf(panel, 'model')).toBe('US$$ $&');
    // "P" is visible once in the MTEXT; the \P line break must stay.
    const p = replaceAllTextMatches(doc, 'P', 'Q', true);
    expect(textOf(p.doc, 'mt')).toBe('{\\fArial|b1;Rev A}\\PNote Q');
    // A brace in the replacement stays text and does not open a format group.
    const brace = replaceAllTextMatches(doc, 'Note', '{x}', true).doc;
    expect(textOf(brace, 'mt')).toBe('{\\fArial|b1;Rev A}\\P\\{x\\} P');
  });

  it('4. the count is what was changed, the same in the panel and in findAndReplaceText', () => {
    const doc = drawing();
    const panel = replaceAllTextMatches(doc, 'Rev A', 'Rev B', true);
    expect(panel.count).toBe(5);
    expect(findAndReplaceText(doc, 'Rev A', 'Rev B', true).matchCount).toBe(5);
    expect(replaceAllTextMatches(doc, 'P', 'Q', true).count).toBe(1);
  });

  it('5. the panel count, the button count and the message agree, also past the list limit', async () => {
    await loadAppLanguage('de');
    const doc = drawing();
    const found = searchText(doc, 'Rev A', true);
    expect(found.total).toBe(6);
    expect(found.locked).toBe(1);
    expect(found.lockedLayers).toEqual(['LOCKED']);
    expect(found.items.find((m) => m.entityId === 'tb')).toMatchObject({ space: doc.layouts[0].id, spaceName: doc.layouts[0].name, field: 'attribute', attrTag: 'REV' });
    const all = replaceAllTextMatches(doc, 'Rev A', 'Rev B', true);
    expect(all).toMatchObject({ count: found.total - found.locked, skippedLocked: 1, lockedLayers: ['LOCKED'] });
    expect(all.changedIds.sort()).toEqual(['model', 'mt', 'sheet', 'tb', 'twin']);
    expect(findReplaceHistoryLines('Rev A', 'Rev B', all.count, all.skippedLocked, all.lockedLayers)).toEqual([
      'FIND: Replaced 5 occurrences of "Rev A" with "Rev B".',
      'FIND: 1 on locked layers not changed (LOCKED). Unlock the layer in the Layers panel and replace again.',
    ]);
    expect(findReplaceHistoryLines('x', 'y', 1)).toEqual(['FIND: Replaced 1 occurrence of "x" with "y".']);
    expect(findReplaceHistoryLines('x', 'y', 0, 2, ['A', 'B'])).toEqual([
      'FIND: 2 on locked layers not changed (A, B). Unlock the layer in the Layers panel and replace again.',
    ]);
    // The history shows the lines in the UI language, with the layer names unchanged.
    const de = commandHistoryLine('FIND: 2 on locked layers not changed (A, B). Unlock the layer in the Layers panel and replace again.', 'de');
    expect(de).toContain('(A, B)');
    expect(de).not.toContain('Unlock the layer');

    const many = createBlankDocument('Many');
    many.entities = Array.from({ length: 2100 }, (_, i) => T(many, `t${i}`, 'M8'));
    const big = searchText(many, 'M8', true);
    expect(big.items).toHaveLength(2000);
    expect(big.total).toBe(2100);
    expect(replaceAllTextMatches(many, 'M8', 'M10', true).count).toBe(2100);
  });

  it('6. replaces one match on a layout and leaves text that changed since the search', () => {
    const doc = drawing();
    const sheet = findTextMatches(doc, 'Rev A', true).find((m) => m.entityId === 'sheet')!;
    const one = replaceSingleTextMatch(doc, sheet, '$&-1');
    expect(textOf(one.doc, 'sheet')).toBe('$&-1');
    expect(textOf(one.doc, 'model')).toBe('Rev A');
    expect(one.doc.entities).toBe(doc.entities);
    // A stale match (the text was edited after the search) changes nothing.
    expect(replaceSingleTextMatch(one.doc, sheet, 'x').changed).toBe(false);
    // In MTEXT one match keeps the codes around it.
    const mt = findTextMatches(doc, 'Rev', true).find((m) => m.entityId === 'mt')!;
    expect(textOf(replaceSingleTextMatch(doc, mt, 'R\\1').doc, 'mt')).toBe('{\\fArial|b1;R\\\\1 A}\\PNote P');
  });

  it('7. MTEXT codes are not text: \\P, \\f…;, groups and escapes', () => {
    expect(mtextVisibleSegments('{\\fArial|b1;Rev A}\\PNote P').map((s) => s.text)).toEqual(['Rev A', 'Note P']);
    expect(mtextVisibleSegments('a\\{b\\}c\\~d\\\\e').map((s) => s.text)).toEqual(['a{b}c d\\e']);
    expect(mtextVisibleSegments('\\H2x;BIG\\Lu\\l').map((s) => s.text)).toEqual(['BIG', 'u']);
    const doc = createBlankDocument('M');
    doc.entities = [{ ...makeBaseProps(doc), id: 'm', type: 'mtext', position: { x: 0, y: 0 }, text: 'a\\{b\\}c', height: 2.5, width: 50, rotation: 0, lineSpacing: 1.35 }];
    expect(searchText(doc, '{b}', true).total).toBe(1);
    expect(textOf(replaceAllTextMatches(doc, '{b}', '[b]', true).doc, 'm')).toBe('a[b]c');
    expect(searchText(doc, 'H', true).total).toBe(0);
  });

  it('8. the Block Editor searches only the block, never the layouts kept beside it', () => {
    const doc = drawing();
    const found = searchText(doc, 'Rev A', true, undefined, { modelOnly: true });
    expect(found.items.every((m) => m.space === 'model')).toBe(true);
    const all = replaceAllTextMatches(doc, 'Rev A', 'Rev B', true, undefined, { modelOnly: true });
    expect(all.count).toBe(3);
    expect(all.doc.layouts).toBe(doc.layouts);
  });

  it('9. a selection limits the search in every space, and an empty query finds nothing', () => {
    const doc = drawing();
    expect(searchText(doc, 'Rev A', true, new Set(['tb', 'locked']))).toMatchObject({ total: 2, locked: 1 });
    expect(searchText(doc, '', true).total).toBe(0);
    expect(replaceAllTextMatches(doc, '', 'x', true).doc).toBe(doc);
    expect(searchText(doc, 'rev a', false).total).toBe(6);
    expect(searchText(doc, 'rev a', true).total).toBe(0);
  });

  it('10. text that already reads as the replacement is not counted and makes no new document (User Test R1)', () => {
    const doc = drawing();
    // Same text: nothing changes, no Undo step.
    const same = replaceAllTextMatches(doc, 'Rev A', 'Rev A', true);
    expect(same.count).toBe(0);
    expect(same.doc).toBe(doc);
    const item = findTextMatches(doc, 'Rev A', true).find((m) => m.entityId === 'model')!;
    expect(item.matchText).toBe('Rev A');
    expect(replaceSingleTextMatch(doc, item, 'Rev A').changed).toBe(false);
    // Case only: "REV A" becomes "Rev A", the ones already "Rev A" are not counted.
    const mixed: CadDocument = { ...doc, entities: [...doc.entities, T(doc, 'upper', 'REV A')] };
    const norm = replaceAllTextMatches(mixed, 'rev a', 'Rev A', false);
    expect(norm.count).toBe(1);
    expect(norm.changedIds).toEqual(['upper']);
    expect(textOf(norm.doc, 'upper')).toBe('Rev A');
  });
});

/**
 * find-erstat-rest-01 (K5): »Erstat alle« for 4711-A also turned "Ref. 4711-AB" into "4711-BB" without a word.
 * Facit (4711-A → 4711-B, whole words on from the start): 13 whole matches, 1 locked, 2 on layers that are off or
 * frozen. 4 are part of a longer word and are left. Replace All changes 12, or 10 without the hidden ones.
 */
function k5(): CadDocument {
  const doc = createBlankDocument('K5');
  const l0 = doc.layers[0];
  doc.layers = [...doc.layers, { ...l0, name: 'OFF', visible: false }, { ...l0, name: 'FROZEN', frozen: true }, { ...l0, name: 'LOCKED', locked: true }];
  doc.blocks = {
    ...doc.blocks,
    TWIN: {
      name: 'TWIN', basePoint: { x: 0, y: 0 }, entities: [],
      attDefs: [
        { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: 2 }, height: 2.5 },
        { tag: 'POS', prompt: 'Pos', defaultValue: '-', position: { x: 0, y: -2 }, height: 2.5 },
      ],
    },
  } as CadDocument['blocks'];
  const mt = (id: string, text: string): CadEntity => ({ ...makeBaseProps(doc), id, type: 'mtext', position: { x: 0, y: 0 }, text, height: 2.5, width: 50, rotation: 0, lineSpacing: 1.35 });
  doc.entities = [
    T(doc, 'ab', 'Ref. 4711-AB'),
    T(doc, 'dot', '4711-A.'),
    T(doc, 'par', '(4711-A)'),
    T(doc, 'slash', '4711-A/2'),
    mt('mt', '{\\fArial|b1;Pos 4711-A}\\PNote 4711-A'),
    mt('mtab', '{\\C1;4711-A}B'),
    T(doc, 'off', '4711-A', 'OFF'),
    T(doc, 'frz', '4711-A', 'FROZEN'),
    T(doc, 'lck', '4711-A', 'LOCKED'),
    { ...makeBaseProps(doc), id: 'dim', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 5, y: 5 }, textOverride: '<> 4711-A' } as CadEntity,
    { ...makeBaseProps(doc), id: 'tbl', type: 'table', position: { x: 0, y: 0 }, rows: 1, cols: 2, colWidths: [10, 10], rowHeights: [5], cells: [['4711-A', 'Bolt']], textHeight: 2, title: 'Stykliste 4711-AB' } as CadEntity,
    { ...makeBaseProps(doc), id: 'ldr', type: 'leader', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], text: 'Se 4711-A', textHeight: 2.5 } as CadEntity,
    { ...makeBaseProps(doc), id: 'twin', type: 'insert', blockName: 'TWIN', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { POS: '4711-A', [POS2]: '4711-A' } } as CadEntity,
  ];
  doc.layouts = doc.layouts.map((l, i) => (i === 0 ? { ...l, paperEntities: [T(doc, 'sheet', 'Rev 4711-A')] } : l));
  return doc;
}

describe('Find & Replace changes only what was asked for and can be seen (find-erstat-rest-01, K5)', () => {
  it('1. whole words are the default: 4711-A finds "4711-A." and "(4711-A)", never 4711-AB or 4711-A/2', () => {
    const doc = k5();
    const found = searchText(doc, '4711-A', false);
    expect(found.total).toBe(13);
    expect(found.items.map((m) => m.entityId)).not.toContain('ab');
    expect(found.items.map((m) => m.entityId)).not.toContain('slash');
    expect(found.items.map((m) => m.entityId)).not.toContain('mtab');
    expect(found.items.some((m) => m.field === 'tableTitle')).toBe(false);
    // The panel says what was left out because it is part of a longer word.
    expect(found.partial).toBe(4);
    expect(found.partialWords).toContain('4711-AB');
    expect(found.partialWords).toContain('4711-A/2');
  });

  it('2. Replace All changes the 12 whole, visible or hidden, unlocked matches, and the count is what changed', () => {
    const doc = k5();
    const r = replaceAllTextMatches(doc, '4711-A', '4711-B', false);
    expect(r.count).toBe(12);
    expect(r.skippedLocked).toBe(1);
    expect(textOf(r.doc, 'ab')).toBe('Ref. 4711-AB');
    expect(textOf(r.doc, 'slash')).toBe('4711-A/2');
    expect(textOf(r.doc, 'mtab')).toBe('{\\C1;4711-A}B');
    expect(textOf(r.doc, 'dot')).toBe('4711-B.');
    expect(textOf(r.doc, 'par')).toBe('(4711-B)');
    expect(textOf(r.doc, 'mt')).toBe('{\\fArial|b1;Pos 4711-B}\\PNote 4711-B');
    expect(textOf(r.doc, 'lck')).toBe('4711-A');
    expect(textOf(r.doc, 'sheet')).toBe('Rev 4711-B');
    expect(attrOf(r.doc, 'twin', 'POS')).toBe('4711-B');
    expect(attrOf(r.doc, 'twin', POS2)).toBe('4711-B');
    const tbl = byId(r.doc, 'tbl') as Extract<CadEntity, { type: 'table' }>;
    expect(tbl.title).toBe('Stykliste 4711-AB');
    expect(tbl.cells[0][0]).toBe('4711-B');
    expect((byId(r.doc, 'dim') as Extract<CadEntity, { type: 'dimension' }>).textOverride).toBe('<> 4711-B');
    // The search says the same number before anything is changed.
    expect(searchText(doc, '4711-A', false, undefined, { replacement: '4711-B' }).replaceable).toBe(12);
    expect(findAndReplaceText(doc, '4711-A', '4711-B').matchCount).toBe(12);
  });

  it('3. hidden layers are counted before Replace and can be left out; locked are never changed', () => {
    const doc = k5();
    const found = searchText(doc, '4711-A', false, undefined, { replacement: '4711-B' });
    expect(found.hidden).toBe(2);
    expect(found.hiddenLayers).toEqual(['OFF', 'FROZEN']);
    expect(found.locked).toBe(1);
    expect(found.items.find((m) => m.entityId === 'off')).toMatchObject({ hidden: true, locked: false });
    const without = searchText(doc, '4711-A', false, undefined, { replacement: '4711-B', includeHidden: false });
    expect(without.replaceable).toBe(10);
    const r = replaceAllTextMatches(doc, '4711-A', '4711-B', false, undefined, { includeHidden: false });
    expect(r.count).toBe(10);
    expect(r.skippedHidden).toBe(2);
    expect(r.hiddenLayers).toEqual(['OFF', 'FROZEN']);
    expect(textOf(r.doc, 'off')).toBe('4711-A');
    expect(textOf(r.doc, 'frz')).toBe('4711-A');
    const hiddenItem = found.items.find((m) => m.entityId === 'frz')!;
    expect(replaceSingleTextMatch(doc, hiddenItem, '4711-B', { includeHidden: false }).changed).toBe(false);
    expect(replaceSingleTextMatch(doc, hiddenItem, '4711-B').changed).toBe(true);
    expect(findReplaceHistoryLines('4711-A', '4711-B', 10, 1, ['LOCKED'], 2, ['OFF', 'FROZEN'])).toEqual([
      'FIND: Replaced 10 occurrences of "4711-A" with "4711-B".',
      'FIND: 1 on locked layers not changed (LOCKED). Unlock the layer in the Layers panel and replace again.',
      'FIND: 2 not visible (layer off or frozen, or hidden) not changed (OFF, FROZEN).',
    ]);
    // A hidden object and a hidden attribute count as not visible too.
    const obj: CadDocument = { ...doc, entities: [{ ...T(doc, 'inv', '4711-A'), visible: false }] };
    expect(searchText(obj, '4711-A', false, undefined, { modelOnly: true })).toMatchObject({ total: 1, hidden: 1 });
    const blkDoc: CadDocument = { ...doc, blocks: { ...doc.blocks, TWIN: { ...doc.blocks.TWIN, attDefs: doc.blocks.TWIN.attDefs!.map((d, i) => (i === 1 ? { ...d, invisible: true } : d)) } }, entities: doc.entities.filter((e) => e.id === 'twin') };
    expect(searchText(blkDoc, '4711-A', false, undefined, { modelOnly: true })).toMatchObject({ total: 2, hidden: 1 });
  });

  it('4. whole words off: every part of a longer word is found and marked with the word it is in', () => {
    const doc = k5();
    const found = searchText(doc, '4711-A', false, undefined, { wholeWord: false });
    expect(found.total).toBe(17);
    expect(found.partial).toBe(4);
    const ab = found.items.find((m) => m.entityId === 'ab')!;
    expect(ab.partOf).toBe('4711-AB');
    expect(found.items.find((m) => m.entityId === 'mtab')!.partOf).toBe('4711-AB');
    expect(found.items.find((m) => m.entityId === 'dot')!.partOf).toBeUndefined();
    expect(replaceAllTextMatches(doc, '4711-A', '4711-B', false, undefined, { wholeWord: false }).count).toBe(16);
  });

  it('5. item numbers, æøå, Turkish, Polish and Chinese', () => {
    const doc = createBlankDocument('Lang');
    doc.entities = [
      T(doc, 'no', 'Pos. 12.5 / A-3.2'),
      T(doc, 'da', 'Bøjle æøå-1 og æøå'),
      T(doc, 'tr', 'İSTANBUL ŞUBESİ ışık'),
      T(doc, 'pl', 'ŻÓŁTY Łącznik'),
      T(doc, 'zh', '六角螺栓 M8'),
      T(doc, 'csv', '4711-A,4711-B 1,5 mm'),
    ];
    // A number or item number with . / - inside is one word.
    expect(searchText(doc, '12', false).total).toBe(0);
    expect(searchText(doc, '12.5', false).total).toBe(1);
    expect(searchText(doc, 'A-3', false).total).toBe(0);
    expect(searchText(doc, 'A-3.2', false).total).toBe(1);
    expect(searchText(doc, 'æøå', false).total).toBe(1);
    expect(searchText(doc, 'ÆØÅ', false).total).toBe(1);
    expect(searchText(doc, 'Bøjle', true).total).toBe(1);
    // Turkish: İ/i and I/ı are pairs; ı is not i.
    expect(searchText(doc, 'istanbul', false).total).toBe(1);
    expect(searchText(doc, 'şubesi', false).total).toBe(1);
    expect(searchText(doc, 'IŞIK', false).total).toBe(1);
    expect(searchText(doc, 'isik', false).total).toBe(0);
    expect(searchText(doc, 'żółty', false).total).toBe(1);
    expect(searchText(doc, 'łącznik', false).total).toBe(1);
    // Chinese has no spaces between words: whole words never hide a match.
    expect(searchText(doc, '螺栓', false).total).toBe(1);
    // A list "4711-A,4711-B": the comma separates; between digits it is a decimal comma.
    expect(searchText(doc, '4711-A', false).total).toBe(1);
    expect(searchText(doc, '1', false).total).toBe(0);
  });

  it('6. MTEXT: a word split by a format code is still one word, a line break ends it', () => {
    const doc = createBlankDocument('M');
    const mt = (id: string, text: string): CadEntity => ({ ...makeBaseProps(doc), id, type: 'mtext', position: { x: 0, y: 0 }, text, height: 2.5, width: 50, rotation: 0, lineSpacing: 1.35 });
    doc.entities = [mt('split', 'X{\\C1;AB}'), mt('br', 'AB\\PX')];
    expect(searchText(doc, 'AB', true).items.map((m) => m.entityId)).toEqual(['br']);
    expect(searchText(doc, 'AB', true, undefined, { wholeWord: false }).items.find((m) => m.entityId === 'split')!.partOf).toBe('XAB');
  });
});

describe('Find & Replace history in the UI language (find-erstat-rest-01)', () => {
  it('the hidden line is translated with the layer names kept', async () => {
    await loadAppLanguage('da');
    const line = findReplaceHistoryLines('a', 'b', 0, 0, [], 2, ['OFF', 'FROZEN'])[0];
    const da = commandHistoryLine(line, 'da');
    expect(da).toContain('(OFF, FROZEN)');
    expect(da).toContain('Ikke ændret');
  });
});
