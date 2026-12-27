import { describe, expect, it } from 'vitest';
import { doubleClickEditFor, type CadDocument, type CadEntity, type InsertEntity, type TextEntity } from '@core/index';
import { parseDxf } from '@dxf/index';
import { replaceAllTextMatches, replaceSingleTextMatch, searchText } from './findReplace';

// titelblok-oplysninger-01 (K5): a received drawing whose title block is a block of plain texts and one field.
// Synthetic drawing, no customer data.
function received(insertLayer = '0'): CadDocument {
  const L: string[] = [];
  const p = (c: number, v: string | number) => L.push(String(c), String(v));
  const line = (x1: number, y1: number, x2: number, y2: number) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  const text = (x: number, y: number, s: string, h = 3.5) => { p(0, 'TEXT'); p(8, '0'); p(10, x); p(20, y); p(30, 0); p(40, h); p(1, s); };
  p(0, 'SECTION'); p(2, 'TABLES'); p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'TB_LOCKED'); p(70, 4); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'LOGO'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'LOGO');
  text(2, 2, 'Kunde ApS', 4);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'KUNDE_TB'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'KUNDE_TB');
  line(0, 0, 180, 0); line(180, 0, 180, 40); line(180, 40, 0, 40); line(0, 40, 0, 0); line(90, 0, 90, 40);
  text(95, 25, 'DWG 22-0815 rev B');
  text(95, 10, 'Beslag til konsol');
  p(0, 'ATTDEF'); p(8, '0'); p(10, 5); p(20, 25); p(30, 0); p(40, 3.5); p(1, '-'); p(3, 'Sag'); p(2, 'SAG'); p(70, 0);
  p(0, 'INSERT'); p(8, '0'); p(2, 'LOGO'); p(10, 5); p(20, 2); p(30, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'INSERT'); p(8, insertLayer); p(66, 1); p(2, 'KUNDE_TB'); p(10, 1000); p(20, 0); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 1005); p(20, 25); p(30, 0); p(40, 3.5); p(1, 'Sag 4711 rev B'); p(2, 'SAG'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  text(0, -50, 'Note: see rev B');
  p(0, 'ENDSEC'); p(0, 'EOF');
  return parseDxf(L.join('\n') + '\n', 'modtaget.dxf');
}

const insertOf = (doc: CadDocument) => doc.entities.find((e): e is InsertEntity => e.type === 'insert' && e.blockName === 'KUNDE_TB')!;
const blockText = (doc: CadDocument, block: string, starts: string) =>
  doc.blocks[block].entities.find((e): e is TextEntity => e.type === 'text' && e.text.startsWith(starts))!;

describe('double-click on a text in a title block from another program', () => {
  const doc = received();
  const tb = insertOf(doc);

  it('a plain text opens the block on exactly that text', () => {
    const rev = blockText(doc, 'KUNDE_TB', 'DWG 22-0815');
    expect(doubleClickEditFor(tb, doc, { x: 1100, y: 26 }, 1)).toEqual({ kind: 'blockText', blockName: 'KUNDE_TB', entityId: rev.id });
    const sub = blockText(doc, 'KUNDE_TB', 'Beslag');
    expect(doubleClickEditFor(tb, doc, { x: 1100, y: 11 }, 1)).toEqual({ kind: 'blockText', blockName: 'KUNDE_TB', entityId: sub.id });
  });

  it('a field edits its value, as before', () => {
    expect(doubleClickEditFor(tb, doc, { x: 1010, y: 26 }, 1)).toEqual({ kind: 'attribute', key: 'SAG' });
  });

  it('a text of a block inside the block names that inner block', () => {
    const logo = blockText(doc, 'LOGO', 'Kunde');
    expect(doubleClickEditFor(tb, doc, { x: 1010, y: 6 }, 1)).toEqual({ kind: 'blockText', blockName: 'LOGO', entityId: logo.id });
  });

  it('a line of the block or empty space only selects', () => {
    expect(doubleClickEditFor(tb, doc, { x: 1090, y: 30 }, 1)).toBeNull();
    expect(doubleClickEditFor(tb, doc, { x: 1170, y: 33 }, 1)).toBeNull();
  });

  it('a title block on a locked layer says so instead of editing', () => {
    const locked = received('TB_LOCKED');
    expect(doubleClickEditFor(insertOf(locked), locked, { x: 1100, y: 26 }, 1)).toEqual({ kind: 'locked', layer: 'TB_LOCKED' });
  });
});

describe('Find & Replace counts and changes text inside blocks', () => {
  it('without the option: says how many are inside blocks and changes none of them', () => {
    const doc = received();
    const r = searchText(doc, 'rev B', false);
    // The note in Model and the field value of the copy; the block's own text is counted apart.
    expect(r.total).toBe(2);
    expect(r.inBlocks).toBe(1);
    expect(r.items.some((m) => m.blockName)).toBe(false);
    const all = replaceAllTextMatches(doc, 'rev B', 'rev C', false);
    expect(blockText(all.doc, 'KUNDE_TB', 'DWG').text).toBe('DWG 22-0815 rev B');
  });

  it('with it: found, shown on the copy of the block, and replaced in one document (one Undo)', () => {
    const doc = received();
    const opts = { includeBlocks: true };
    const r = searchText(doc, 'rev B', false, undefined, opts);
    expect(r.total).toBe(3);
    expect(r.inBlocks).toBe(1);
    const inBlock = r.items.find((m) => m.blockName === 'KUNDE_TB')!;
    expect(inBlock.entityId).toBe(insertOf(doc).id);
    expect(inBlock.space).toBe('model');
    expect(inBlock.blockEntityId).toBe(blockText(doc, 'KUNDE_TB', 'DWG').id);
    expect(inBlock.bbox?.minX).toBeCloseTo(1000, 0);
    const all = replaceAllTextMatches(doc, 'rev B', 'rev C', false, undefined, opts);
    expect(all.count).toBe(3);
    expect(blockText(all.doc, 'KUNDE_TB', 'DWG').text).toBe('DWG 22-0815 rev C');
    expect(insertOf(all.doc).attributes?.SAG).toBe('Sag 4711 rev C');
    // The rest of the drawing is the same objects: one new document, one Undo step.
    expect(all.doc.blocks.LOGO).toBe(doc.blocks.LOGO);
    expect(all.changedIds).toContain(insertOf(doc).id);
  });

  it('Replace on one match inside a block changes only that text', () => {
    const doc = received();
    const item = searchText(doc, 'rev B', false, undefined, { includeBlocks: true }).items.find((m) => m.blockName)!;
    const one = replaceSingleTextMatch(doc, item, 'rev C');
    expect(one.changed).toBe(true);
    expect(blockText(one.doc, 'KUNDE_TB', 'DWG').text).toBe('DWG 22-0815 rev C');
    expect(insertOf(one.doc).attributes?.SAG).toBe('Sag 4711 rev B');
    expect((one.doc.entities.find((e) => e.type === 'text') as CadEntity & { text: string }).text).toBe('Note: see rev B');
  });

  it('text in a block whose copy is on a locked layer is found but not changed', () => {
    const doc = received('TB_LOCKED');
    const opts = { includeBlocks: true };
    const r = searchText(doc, 'DWG', false, undefined, opts);
    expect(r.total).toBe(1);
    expect(r.locked).toBe(1);
    expect(r.lockedLayers).toEqual(['TB_LOCKED']);
    const all = replaceAllTextMatches(doc, 'DWG', 'TEGN', false, undefined, opts);
    expect(all.count).toBe(0);
    expect(all.skippedLocked).toBe(1);
    expect(all.doc).toBe(doc);
  });

  it('a block nobody uses and the Block Editor are not searched for blocks', () => {
    const doc = received();
    const unused: CadDocument = { ...doc, entities: doc.entities.filter((e) => e.type !== 'insert') };
    expect(searchText(unused, 'DWG', false, undefined, { includeBlocks: true }).inBlocks).toBe(0);
    expect(searchText(doc, 'DWG', false, undefined, { includeBlocks: true, modelOnly: true }).inBlocks).toBe(0);
  });
});
