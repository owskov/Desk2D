import { describe, expect, it } from 'vitest';
import { doubleClickEditFor, makeBaseProps, type CadDocument, type CadEntity, type TableEntity } from '@core/index';
import { parseDxf } from '@dxf/index';

// dobbeltklik-redigerer-01: what a double-click edits on each object (synthetic drawing, no customer data).
function drawing(): CadDocument {
  const L: string[] = [];
  const p = (c: number, v: string | number) => L.push(String(c), String(v));
  const line = (x1: number, y1: number, x2: number, y2: number) => { p(0, 'LINE'); p(8, '0'); p(10, x1); p(20, y1); p(30, 0); p(11, x2); p(21, y2); p(31, 0); };
  p(0, 'SECTION'); p(2, 'TABLES'); p(0, 'TABLE'); p(2, 'LAYER'); p(70, 2);
  p(0, 'LAYER'); p(2, '0'); p(70, 0); p(62, 7); p(6, 'CONTINUOUS');
  p(0, 'LAYER'); p(2, 'LOCKED'); p(70, 4); p(62, 3); p(6, 'CONTINUOUS');
  p(0, 'ENDTAB'); p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'BLOCKS');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'ROOM'); p(70, 2); p(10, 0); p(20, 0); p(30, 0); p(3, 'ROOM');
  line(0, 0, 60, 0); line(60, 0, 60, 30);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 4); p(20, 18); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Name'); p(2, 'NAME'); p(70, 0);
  p(0, 'ATTDEF'); p(8, '0'); p(10, 4); p(20, 6); p(30, 0); p(40, 5); p(1, '-'); p(3, 'Area'); p(2, 'AREA'); p(70, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'BLOCK'); p(8, '0'); p(2, 'CHAIR'); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, 'CHAIR');
  line(0, 0, 20, 0);
  p(0, 'ENDBLK'); p(8, '0');
  p(0, 'ENDSEC');
  p(0, 'SECTION'); p(2, 'ENTITIES');
  p(0, 'TEXT'); p(8, '0'); p(10, 0); p(20, 0); p(30, 0); p(40, 8); p(1, 'Kitchen');
  p(0, 'MTEXT'); p(8, 'LOCKED'); p(10, 0); p(20, -60); p(30, 0); p(40, 8); p(41, 80); p(71, 1); p(1, 'Locked note');
  p(0, 'INSERT'); p(8, '0'); p(66, 1); p(2, 'ROOM'); p(10, 120); p(20, 0); p(30, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 124); p(20, 18); p(30, 0); p(40, 5); p(1, 'Kokken'); p(2, 'NAME'); p(70, 0);
  p(0, 'ATTRIB'); p(8, '0'); p(10, 124); p(20, 6); p(30, 0); p(40, 5); p(1, '12 m2'); p(2, 'AREA'); p(70, 0);
  p(0, 'SEQEND'); p(8, '0');
  p(0, 'INSERT'); p(8, '0'); p(2, 'CHAIR'); p(10, 220); p(20, 0); p(30, 0);
  line(0, 100, 50, 100);
  p(0, 'ENDSEC'); p(0, 'EOF');
  return parseDxf(L.join('\n') + '\n', 'rooms.dxf');
}

const of = (doc: CadDocument, pred: (e: CadEntity) => boolean): CadEntity => {
  const e = doc.entities.find(pred);
  if (!e) throw new Error('fixture object missing');
  return e;
};

describe('doubleClickEditFor', () => {
  const doc = drawing();

  it('text → Content, line → nothing', () => {
    expect(doubleClickEditFor(of(doc, (e) => e.type === 'text'), doc, { x: 5, y: 3 }, 1)).toEqual({ kind: 'field', field: 'content' });
    expect(doubleClickEditFor(of(doc, (e) => e.type === 'line'), doc, { x: 5, y: 100 }, 1)).toBeNull();
  });

  it('a text on a locked layer names the layer instead of editing', () => {
    expect(doubleClickEditFor(of(doc, (e) => e.type === 'mtext'), doc, { x: 5, y: -62 }, 1)).toEqual({ kind: 'locked', layer: 'LOCKED' });
  });

  it('a block field: the field whose text was double-clicked; elsewhere on the block nothing', () => {
    const room = of(doc, (e) => e.type === 'insert' && e.blockName === 'ROOM');
    expect(doubleClickEditFor(room, doc, { x: 130, y: 20 }, 1)).toEqual({ kind: 'attribute', key: 'NAME' });
    expect(doubleClickEditFor(room, doc, { x: 130, y: 8 }, 1)).toEqual({ kind: 'attribute', key: 'AREA' });
    expect(doubleClickEditFor(room, doc, { x: 180, y: 15 }, 1)).toBeNull();
  });

  it('a block field within reach, but a line of the block is nearer: the block wins, the field box stays shut', () => {
    const room = of(doc, (e) => e.type === 'insert' && e.blockName === 'ROOM');
    // On the bottom line next to the insertion grip. The AREA text (y 6..11) is about 6 away, inside the reach of 8.
    expect(doubleClickEditFor(room, doc, { x: 121, y: 0.5 }, 8)).toBeNull();
    // Just left of the AREA text, far from every line: still the field.
    expect(doubleClickEditFor(room, doc, { x: 123, y: 8 }, 8)).toEqual({ kind: 'attribute', key: 'AREA' });
  });

  it('a block without fields → nothing (it is only selected)', () => {
    expect(doubleClickEditFor(of(doc, (e) => e.type === 'insert' && e.blockName === 'CHAIR'), doc, { x: 225, y: 0 }, 1)).toBeNull();
  });

  it('a table: the cell under the cursor (also beyond row 8), the title row → Title, outside → nothing', () => {
    const table: TableEntity = {
      ...makeBaseProps(doc), type: 'table', position: { x: 0, y: 0 }, rows: 10, cols: 3,
      colWidths: [30, 40, 50], rowHeights: Array(10).fill(10), cells: Array.from({ length: 10 }, () => ['', '', '']),
      textHeight: 4, title: 'Parts',
    } as TableEntity;
    const titleH = 4 * 2.2;
    expect(doubleClickEditFor(table, doc, { x: 10, y: -2 }, 1)).toEqual({ kind: 'field', field: 'title' });
    expect(doubleClickEditFor(table, doc, { x: 45, y: -titleH - 15 }, 1)).toEqual({ kind: 'cell', row: 1, col: 1 });
    expect(doubleClickEditFor(table, doc, { x: 100, y: -titleH - 5 }, 1)).toEqual({ kind: 'cell', row: 0, col: 2 });
    expect(doubleClickEditFor(table, doc, { x: 10, y: -titleH - 95 }, 1)).toEqual({ kind: 'cell', row: 9, col: 0 });
    expect(doubleClickEditFor(table, doc, { x: 10, y: -titleH - 115 }, 1)).toBeNull();
    expect(doubleClickEditFor(table, doc, { x: 10, y: -titleH - 105 }, 1)).toBeNull();
  });
});
