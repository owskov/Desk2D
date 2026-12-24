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
