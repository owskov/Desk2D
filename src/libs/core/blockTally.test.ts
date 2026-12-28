import { describe, expect, it } from 'vitest';
import {
  bomToCsv,
  bomToTable,
  buildBom,
  type CadDocument,
  type CadEntity,
  countDrawingObjects,
  createBlankDocument,
  createCountTableEntity,
  explodeEntity,
  type InsertEntity,
  makeBaseProps,
} from '@core/index';
import { parseDxf } from '@dxf/index';
import { runCountCheck } from '../agent/inspect';
import { expectGrowth } from '../../test-support/growth';

// count-blokke-i-blokke-01: COUNT, the parts list (BOM), its table and its CSV count the blocks that lie inside
// other blocks. The facit below is worked out by hand from the drawing each test builds (synthetic, no customer data).
//
// | Case                                   | Block     | Total | In the drawing | Inside other blocks |
// |----------------------------------------|-----------|-------|----------------|---------------------|
// | Kitchen island with 3 stools + 1 stool | STOOL     | 4     | 1              | 3                   |
// |                                        | ISLAND    | 1     | 1              | 0                   |
// | 3 levels: KITCHEN ⊃ 2 ISLAND ⊃ 3 STOOL | STOOL     | 7     | 0              | 7 (2×3 + 1)         |
// |   (+1 STOOL directly in KITCHEN)       | ISLAND    | 2     | 0              | 2                   |
// | Rows × columns in 2 levels (MINSERT)   | CHAIR     | 24    | 0              | 24 (6 ROW × 4)      |
// |   ROW = 1×4 CHAIR, drawing 3×2 ROW     | ROW       | 6     | 6              | 0                   |
// | Mirrored + scaled island               | STOOL     | 3     | 0              | 3                   |
// | Empty block, loose and 2 inside        | EMPTY     | 3     | 1              | 2                   |
// | Anonymous *U1 with 2 stools            | STOOL     | 2     | 0              | 2; *U1 is 1         |
// | Xref holding a stool                   | STOOL     | 0     | the xref is 1 "External reference" object |
// | Stool on an off / frozen layer inside  | STOOL     | 1     | only the one on a visible layer counts    |
// | Island on an off layer                 | STOOL     | 0     | nothing inside a hidden block counts      |
// | Title block on a sheet                 | TITLE     | 0     | sheets are not part of the model count    |
// | Ring A ⊃ B ⊃ A                         | A 1, B 1  |       | stops; the loop is reported, not followed |

const base = (doc: CadDocument) => makeBaseProps(doc);

function circle(doc: CadDocument, id: string, layer = '0'): CadEntity {
  return { ...base(doc), id, layer, type: 'circle', center: { x: 0, y: 0 }, radius: 200 } as CadEntity;
}

function ins(doc: CadDocument, id: string, blockName: string, x = 0, y = 0, extra: Partial<InsertEntity> = {}): InsertEntity {
  return { ...base(doc), id, layer: '0', type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, ...extra } as InsertEntity;
}

function def(doc: CadDocument, name: string, entities: CadEntity[]) {
  doc.blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities };
}

function layer(doc: CadDocument, name: string, opts: { visible?: boolean; frozen?: boolean } = {}) {
  doc.layers.push({ name, color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: opts.visible ?? true, frozen: opts.frozen ?? false, locked: false, printable: true });
}

/** The kitchen from the report: an island block with 3 stools inside, plus one loose stool. */
function kitchen(): CadDocument {
  const d = createBlankDocument('kitchen', 'mm');
  def(d, 'STOOL', [circle(d, 'st-c')]);
  def(d, 'ISLAND', [
    { ...base(d), id: 'is-top', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 900 }, { x: 0, y: 900 }] } as CadEntity,
    ins(d, 'is-s1', 'STOOL', 400, -300),
    ins(d, 'is-s2', 'STOOL', 1000, -300),
    ins(d, 'is-s3', 'STOOL', 1600, -300),
  ]);
  d.entities.push(ins(d, 'island', 'ISLAND', 1000, 1000), ins(d, 'loose', 'STOOL', 5000, 1000));
  return d;
}

const item = (doc: CadDocument, name: string, opts?: Parameters<typeof countDrawingObjects>[1]) =>
  countDrawingObjects(doc, opts).items.find((i) => i.kind === 'block' && i.key === name);
const bomQty = (doc: CadDocument, name: string, opts: Parameters<typeof buildBom>[1] = {}) =>
  buildBom(doc, { groupBy: 'block', ...opts }).rows.find((r) => r.values.name === name)?.values.qty;

describe('COUNT counts blocks inside other blocks (facit)', () => {
  it('K3: an island with 3 stools and 1 loose stool gives STOOL 4 (1 in the drawing, 3 inside other blocks)', () => {
    const d = kitchen();
    const stool = item(d, 'STOOL')!;
    expect(stool.count).toBe(4);
    expect(stool.looseCount).toBe(1);
    expect(stool.nestedCount).toBe(3);
    expect(stool.entityIds).toEqual(['loose']);
    // A click on the row selects what can be selected: the loose stool and the island that holds the other 3.
    expect(stool.hostIds).toEqual(['island']);
    expect(stool.hostNames).toEqual(['ISLAND']);
    const island = item(d, 'ISLAND')!;
    expect([island.count, island.looseCount, island.nestedCount]).toEqual([1, 1, 0]);
    // The number of objects placed in the drawing does not change.
    expect(countDrawingObjects(d).totalObjects).toBe(2);
  });

  it('three levels: KITCHEN ⊃ 2 × ISLAND ⊃ 3 × STOOL, plus a stool directly in KITCHEN', () => {
    const d = kitchen();
    d.entities = [];
    def(d, 'KITCHEN', [ins(d, 'k-i1', 'ISLAND', 0, 0), ins(d, 'k-i2', 'ISLAND', 0, 3000), ins(d, 'k-s', 'STOOL', 4000, 0)]);
    d.entities.push(ins(d, 'kitchen', 'KITCHEN'));
    expect(item(d, 'STOOL')).toMatchObject({ count: 7, looseCount: 0, nestedCount: 7, hostIds: ['kitchen'] });
    expect(item(d, 'ISLAND')).toMatchObject({ count: 2, looseCount: 0, nestedCount: 2 });
    expect(item(d, 'KITCHEN')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
  });

  it('rows and columns (MINSERT) in two levels: 3 × 2 ROW, each a 1 × 4 MINSERT of CHAIR, gives 24 chairs', () => {
    const dxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, 'CHAIR', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'CHAIR',
      0, 'CIRCLE', 8, '0', 10, 0, 20, 0, 30, 0, 40, 200,
      0, 'ENDBLK', 8, '0',
      0, 'BLOCK', 8, '0', 2, 'ROW', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'ROW',
      0, 'INSERT', 8, '0', 2, 'CHAIR', 10, 0, 20, 0, 30, 0, 70, 4, 71, 1, 44, 500, 45, 0,
      0, 'ENDBLK', 8, '0',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'INSERT', 8, '0', 2, 'ROW', 10, 0, 20, 0, 30, 0, 70, 2, 71, 3, 44, 3000, 45, 1000,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const d = parseDxf(dxf, 'rows.dxf');
    expect(item(d, 'ROW')).toMatchObject({ count: 6, looseCount: 6, nestedCount: 0 });
    expect(item(d, 'CHAIR')).toMatchObject({ count: 24, looseCount: 0, nestedCount: 24 });
    expect(bomQty(d, 'CHAIR')).toBe(24);
  });

  it('a mirrored and scaled island still holds 3 stools, and a mirrored stool inside counts', () => {
    const d = kitchen();
    d.entities = [ins(d, 'm', 'ISLAND', 0, 0, { scaleX: -1, scaleY: 2.5, rotation: 0.7 })];
    d.blocks.ISLAND.entities[1] = ins(d, 'is-s1', 'STOOL', 400, -300, { scaleX: -1 });
    expect(item(d, 'STOOL')).toMatchObject({ count: 3, nestedCount: 3 });
  });

  it('empty blocks count as copies; anonymous *U blocks count and so do the blocks inside them', () => {
    const d = kitchen();
    d.entities = [];
    def(d, 'EMPTY', []);
    def(d, 'HOLDER', [ins(d, 'h-e1', 'EMPTY'), ins(d, 'h-e2', 'EMPTY', 100)]);
    def(d, '*U1', [ins(d, 'u-s1', 'STOOL'), ins(d, 'u-s2', 'STOOL', 500)]);
    d.entities.push(ins(d, 'e', 'EMPTY'), ins(d, 'h', 'HOLDER', 0, 2000), ins(d, 'u', '*U1', 0, 4000));
    expect(item(d, 'EMPTY')).toMatchObject({ count: 3, looseCount: 1, nestedCount: 2 });
    expect(item(d, '*U1')).toMatchObject({ count: 1, looseCount: 1 });
    expect(item(d, 'STOOL')).toMatchObject({ count: 2, looseCount: 0, nestedCount: 2, hostNames: ['*U1'] });
  });

  it('blocks inside an external reference belong to the other drawing and are not counted', () => {
    const d = kitchen();
    d.entities = [{
      ...base(d), id: 'x', type: 'xref', name: 'NEIGHBOUR', fileName: 'neighbour.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      entities: [ins(d, 'x-s', 'STOOL'), ins(d, 'x-i', 'ISLAND')],
    } as CadEntity];
    def(d, 'WITHXREF', [d.entities[0]]);
    d.entities.push(ins(d, 'wx', 'WITHXREF', 0, 5000));
    expect(item(d, 'STOOL')).toBeUndefined();
    expect(item(d, 'ISLAND')).toBeUndefined();
    expect(countDrawingObjects(d).items.find((i) => i.key === 'xref')?.count).toBe(1);
  });

  it('hidden objects follow the same rule as before: off, frozen or hidden is not counted, also inside a block', () => {
    const d = kitchen();
    layer(d, 'OFF', { visible: false });
    layer(d, 'FROZEN', { frozen: true });
    layer(d, 'FURNITURE');
    d.blocks.ISLAND.entities[1] = { ...ins(d, 'is-s1', 'STOOL', 400, -300), layer: 'OFF' } as InsertEntity;
    d.blocks.ISLAND.entities[2] = { ...ins(d, 'is-s2', 'STOOL', 1000, -300), layer: 'FROZEN' } as InsertEntity;
    d.blocks.ISLAND.entities[3] = { ...ins(d, 'is-s3', 'STOOL', 1600, -300), visible: false } as InsertEntity;
    d.entities = [{ ...ins(d, 'island', 'ISLAND'), layer: 'FURNITURE' } as InsertEntity];
    expect(item(d, 'STOOL')).toBeUndefined();
    // "Include objects on hidden layers" in the parts list also includes them inside blocks.
    expect(bomQty(d, 'STOOL', { includeHidden: true })).toBe(3);

    // A stool on layer 0 inside an island on an off layer is hidden with the island.
    const e = kitchen();
    layer(e, 'OFF', { visible: false });
    e.entities = [{ ...ins(e, 'island', 'ISLAND'), layer: 'OFF' } as InsertEntity];
    expect(item(e, 'STOOL')).toBeUndefined();
    expect(bomQty(e, 'STOOL')).toBeUndefined();
    // Layer 0 inside a block takes the layer of the block that holds it: a nested holder on an off layer hides its stools.
    const f = kitchen();
    layer(f, 'OFF', { visible: false });
    def(f, 'OUTER', [{ ...ins(f, 'o-i', 'ISLAND'), layer: 'OFF' } as InsertEntity, ins(f, 'o-s', 'STOOL')]);
    f.entities = [ins(f, 'outer', 'OUTER')];
    expect(item(f, 'STOOL')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(f, 'ISLAND')).toBeUndefined();
  });

  it('blocks drawn on a sheet are not counted; model blocks shown in viewports count once', () => {
    const d = kitchen();
    def(d, 'TITLE', [circle(d, 't-c')]);
    d.layouts[0].paperEntities = [ins(d, 'title', 'TITLE'), ins(d, 'sheet-stool', 'STOOL')];
    expect(item(d, 'TITLE')).toBeUndefined();
    expect(item(d, 'STOOL')?.count).toBe(4);
  });

  it('a ring of blocks (A ⊃ B ⊃ A, C ⊃ C) does not hang and is reported', () => {
    const d = createBlankDocument('ring', 'mm');
    def(d, 'A', [circle(d, 'a-c'), ins(d, 'a-b', 'B')]);
    def(d, 'B', [circle(d, 'b-c'), ins(d, 'b-a', 'A')]);
    def(d, 'C', [ins(d, 'c-c', 'C'), ins(d, 'c-a', 'A')]);
    d.entities.push(ins(d, 'a', 'A'), ins(d, 'b', 'B', 1000), ins(d, 'c', 'C', 2000));
    const r = countDrawingObjects(d);
    const get = (n: string) => r.items.find((i) => i.key === n);
    // A: loose 1 + inside B (top-level B) 1 + inside C 1 = 3. B: loose 1 + inside A 1 + inside C→A 1 = 3. C: only loose.
    expect(get('A')).toMatchObject({ count: 3, looseCount: 1, nestedCount: 2 });
    expect(get('B')).toMatchObject({ count: 3, looseCount: 1, nestedCount: 2 });
    expect(get('C')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
    expect(r.warnings.join(' ')).toMatch(/contains itself/);
  });
});

describe('Parts list, its table and CSV use the same count as COUNT', () => {
  it('the parts list counts nested blocks by default; COUNT, BOM, the table and the CSV agree', () => {
    const d = kitchen();
    const bom = buildBom(d, { groupBy: 'block' });
    const stool = bom.rows.find((r) => r.values.name === 'STOOL')!;
    expect(stool.values.qty).toBe(4);
    expect(stool.values.nested).toBe(3);
    // The island is its own row: an assembly and its parts are listed separately, each copy once.
    expect(bom.rows.find((r) => r.values.name === 'ISLAND')?.values.qty).toBe(1);
    expect(bom.defaultColumnKeys).toContain('nested');
    // The row selects the loose stool and the island that holds the others.
    expect(stool.entityIds.sort()).toEqual(['island', 'loose']);
    const csv = bomToCsv(bom, ['name', 'qty', 'nested'], ';').replace('﻿', '').split('\r\n');
    expect(csv[0]).toBe('Block;Qty;Inside other blocks');
    expect(csv).toContain('STOOL;4;3');
    expect(csv).toContain('ISLAND;1;0');
    const tbl = bomToTable(bom, ['name', 'qty'], d, { x: 0, y: 0 });
    expect(tbl.cells).toContainEqual(['STOOL', '4']);
    expect(item(d, 'STOOL')?.count).toBe(4);
    const countTbl = createCountTableEntity(d, { x: 0, y: 0 });
    expect(countTbl.cells[0]).toEqual(['Item', 'Kind', 'Qty', 'In the drawing', 'Inside other blocks']);
    expect(countTbl.cells).toContainEqual(['STOOL', 'Block', '4', '1', '3']);
    expect(runCountCheck(d).data.items.find((i) => i.key === 'STOOL')).toMatchObject({ count: 4, inDrawing: 1, insideOtherBlocks: 3 });
  });

  it('"only blocks placed in the drawing" gives the old list without nested copies', () => {
    const d = kitchen();
    const bom = buildBom(d, { groupBy: 'block', nested: false });
    expect(bom.rows.find((r) => r.values.name === 'STOOL')?.values.qty).toBe(1);
    expect(bom.defaultColumnKeys).not.toContain('nested');
  });

  it('nested copies are grouped by their own attribute values and follow the block type filter', () => {
    const d = kitchen();
    d.blocks.STOOL.attDefs = [{ tag: 'ITEMNO', prompt: 'Item no.', defaultValue: 'S-1', position: { x: 0, y: 0 }, height: 50, invisible: true }];
    d.blocks.ISLAND.entities[2] = ins(d, 'is-s2', 'STOOL', 1000, -300, { attributes: { ITEMNO: 'S-2' } });
    const bom = buildBom(d);
    const rows = bom.rows.filter((r) => r.values.name === 'STOOL').map((r) => [r.values['attr:ITEMNO'], r.values.qty, r.values.nested]);
    expect(rows).toEqual([['S-1', 3, 2], ['S-2', 1, 1]]);
    // Filtering to STOOL still finds the stools inside the island (the island itself is filtered away).
    const only = buildBom(d, { groupBy: 'block', blockNames: new Set(['STOOL']) });
    expect(only.rows.map((r) => [r.values['attr:ITEMNO'], r.values.qty, r.values.nested])).toEqual(rows);
    expect(only.blockNames).toEqual(['ISLAND', 'STOOL']);
  });

  it('a selection counts only what is inside the selected blocks', () => {
    const d = kitchen();
    expect(item(d, 'STOOL', { ids: new Set(['island']) })).toMatchObject({ count: 3, looseCount: 0, nestedCount: 3 });
    expect(bomQty(d, 'STOOL', { ids: new Set(['loose']) })).toBe(1);
  });
});

describe('Large drawing: the count per block definition is worked out once and reused', () => {
  it('counts 20 000 rooms with 3 levels of nesting quickly and exactly', () => {
    const makeDoc = (rooms: number) => {
      const d = createBlankDocument('large', 'mm');
      def(d, 'CHAIR', [circle(d, 'c')]);
      def(d, 'TABLE', Array.from({ length: 6 }, (_, i) => ins(d, `t${i}`, 'CHAIR', i * 100)));
      def(d, 'ROOM', Array.from({ length: 10 }, (_, i) => ins(d, `r${i}`, 'TABLE', 0, i * 1000)));
      for (let i = 0; i < rooms; i++) d.entities.push(ins(d, `room${i}`, 'ROOM', i * 10_000));
      return d;
    };
    const small = makeDoc(5_000);
    const big = makeDoc(20_000);
    expectGrowth({
      label: 'blockTally + buildBom 3-level nesting (5k -> 20k rooms)',
      sizes: [5_000, 20_000],
      prepare: (n) => ({ ...(n === 5_000 ? small : big) }),
      measure: (d) => ({
        chair: item(d, 'CHAIR')!,
        bom: buildBom(d, { groupBy: 'block' }),
      }),
      check: ({ chair, bom }, n) => {
        expect(chair.count).toBe(n * 60);
        expect(bom.rows.find((r) => r.values.name === 'TABLE')?.values.qty).toBe(n * 10);
      },
    });
  });

  it('reuses memoized clipped-nested block counts across many copies (linear scaling)', () => {
    const makeDoc = (copies: number) => {
      const d = createBlankDocument('large-clipped', 'mm');
      def(d, 'LEAF', [
        { ...base(d), id: 'lf', type: 'line', layer: '0', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } } as CadEntity,
      ]);
      def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 20, 20), ins(d, 'm-l2', 'LEAF', 200, 20)]);
      def(d, 'TOP', [
        ins(d, 't-m', 'MID', 0, 0, {
          clipPolygon: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: 0, y: 60 }],
        }),
      ]);
      for (let i = 0; i < copies; i++) d.entities.push(ins(d, `top${i}`, 'TOP', i * 500));
      return d;
    };
    const small = makeDoc(2_500);
    const large = makeDoc(10_000);
    expectGrowth({
      label: 'blockTally clipped-nested memoization (2.5k -> 10k copies)',
      sizes: [2_500, 10_000],
      prepare: (n) => ({ ...(n === 2_500 ? small : large) }),
      measure: (d) => ({
        count: item(d, 'LEAF')!.count,
        bom: bomQty(d, 'LEAF'),
      }),
      check: ({ count, bom }, n) => {
        expect(count).toBe(n);
        expect(bom).toBe(n);
      },
    });
  });
});

describe('Clipped blocks: COUNT and BOM match canvas and EXPLODE at every nesting level', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
  ];
  const line = (doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, lyr = '0'): CadEntity =>
    ({ ...base(doc), id, layer: lyr, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

  it('clipped MID inside unclipped TOP counts only the LEAF kept by the clip (COUNT and BOM)', () => {
    const d = createBlankDocument('nested-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -10, 0, 10, 0)]);
    def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 25, 25), ins(d, 'm-l2', 'LEAF', 200, 25)]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    const top = ins(d, 'top', 'TOP', 100, 100);
    d.entities.push(top);

    const explodedLines = (explodeEntity(top, d) ?? []).filter((e) => e.type === 'line');
    expect(explodedLines).toHaveLength(1);
    expect(item(d, 'TOP')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
    expect(item(d, 'MID')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(item(d, 'LEAF')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(bomQty(d, 'TOP')).toBe(1);
    expect(bomQty(d, 'MID')).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);
  });

  it('top-level clipped and unclipped copies of the same block on the same layer are counted independently', () => {
    const d = createBlankDocument('mixed-top-clip', 'mm');
    def(d, 'STOOL', [line(d, 's', -10, 0, 10, 0)]);
    def(d, 'ISLAND', [ins(d, 's1', 'STOOL', 20, 0), ins(d, 's2', 'STOOL', 100, 0), ins(d, 's3', 'STOOL', 200, 0)]);
    d.entities.push(
      ins(d, 'i-full', 'ISLAND', 0, 0),
      ins(d, 'i-clip', 'ISLAND', 0, 500, { clipPolygon: rect(-5, 480, 50, 520) }),
    );
    expect(item(d, 'ISLAND')).toMatchObject({ count: 2, looseCount: 2, nestedCount: 0 });
    expect(item(d, 'STOOL')).toMatchObject({ count: 4, looseCount: 0, nestedCount: 4 });
    expect(bomQty(d, 'STOOL')).toBe(4);
  });

  it('multi-level clipped inside clipped (3 levels) counts only leaves surviving all clips', () => {
    const d = createBlankDocument('clip-in-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -4, 0, 4, 0)]);
    def(d, 'SUB', [
      ins(d, 'l-in', 'LEAF', 20, 20),       // inside SUB, MID, TOP
      ins(d, 'l-out-sub', 'LEAF', 80, 20),  // outside SUB clip (0..50)
      ins(d, 'l-out-mid', 'LEAF', 40, 20),  // inside SUB clip (0..50), outside MID clip (0..30)
      ins(d, 'l-out-top', 'LEAF', 20, 40),  // inside SUB (y<=50) & MID (y<=50), outside TOP clip (y<=30)
    ]);
    def(d, 'MID', [ins(d, 'm-s', 'SUB', 0, 0, { clipPolygon: rect(0, 0, 50, 50) })]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 30, 50) })]);
    const top = ins(d, 'top', 'TOP', 0, 0, { clipPolygon: rect(0, 0, 100, 30) });
    d.entities.push(top);

    const explodedLines = (explodeEntity(top, d) ?? []).filter((e) => e.type === 'line');
    expect(explodedLines).toHaveLength(1);
    expect(item(d, 'LEAF')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'SUB')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'MID')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(bomQty(d, 'LEAF')).toBe(1);

    // If TOP's clip only covers the area MID already clipped out, neither MID nor SUB nor LEAF survives.
    const topEmpty = ins(d, 'top-empty', 'TOP', 0, 0, { clipPolygon: rect(35, 0, 90, 50) });
    d.entities = [topEmpty];
    expect(explodeEntity(topEmpty, d)).toHaveLength(0);
    expect(item(d, 'MID')).toBeUndefined();
    expect(item(d, 'SUB')).toBeUndefined();
    expect(item(d, 'LEAF')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBeUndefined();
  });

  it('mirrored and rotated clipped blocks match EXPLODE at top level and when nested', () => {
    const d = createBlankDocument('mirror-rot-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -5, 0, 5, 0)]);
    def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 20, 0), ins(d, 'm-l2', 'LEAF', 80, 0)]);
    def(d, 'TOP', [
      ins(d, 't-m', 'MID', 100, 0, { scaleX: -1, clipPolygon: rect(0, -20, 50, 20) }),
    ]);
    const topUnclipped = ins(d, 'top-u', 'TOP', 10, 10, { scaleX: -1, scaleY: 1, rotation: Math.PI / 3 });
    d.entities = [topUnclipped];
    expect((explodeEntity(topUnclipped, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(1);
    expect(item(d, 'LEAF')?.count).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);

    const topKept = ins(d, 'top-k', 'TOP', 0, 0, { rotation: Math.PI / 2, clipPolygon: rect(-15, 5, 15, 35) });
    d.entities = [topKept];
    expect((explodeEntity(topKept, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(1);
    expect(item(d, 'LEAF')?.count).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);

    const topCut = ins(d, 'top-c', 'TOP', 0, 0, { rotation: Math.PI / 2, clipPolygon: rect(-15, 65, 15, 95) });
    d.entities = [topCut];
    expect((explodeEntity(topCut, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(0);
    expect(item(d, 'LEAF')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBeUndefined();
  });

  it('off, frozen and hidden layers inside clipped blocks are excluded unless includeHidden is set', () => {
    const d = createBlankDocument('clip-layers', 'mm');
    layer(d, 'OFF', { visible: false });
    layer(d, 'FROZEN', { frozen: true });
    def(d, 'LEAF', [line(d, 'lf', -5, 0, 5, 0)]);
    def(d, 'LEAF_MIXED', [line(d, 'vis-out', 150, 0, 170, 0, '0'), line(d, 'off-in', -5, 0, 5, 0, 'OFF')]);
    def(d, 'MID', [
      ins(d, 'l-vis', 'LEAF', 20, 20),
      { ...ins(d, 'l-off', 'LEAF', 25, 20), layer: 'OFF' } as InsertEntity,
      { ...ins(d, 'l-frz', 'LEAF', 30, 20), layer: 'FROZEN' } as InsertEntity,
      ins(d, 'l-hid', 'LEAF', 35, 20, { visible: false }),
      ins(d, 'l-out', 'LEAF', 200, 20),
      ins(d, 'l-mix', 'LEAF_MIXED', 20, 20),
    ]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    d.entities = [ins(d, 'top', 'TOP')];

    expect(item(d, 'LEAF')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'LEAF_MIXED')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBe(1);
    expect(bomQty(d, 'LEAF_MIXED')).toBeUndefined();
    expect(bomQty(d, 'LEAF', { includeHidden: true })).toBe(4);
    expect(bomQty(d, 'LEAF_MIXED', { includeHidden: true })).toBe(1);
  });

  it('self-referencing rings inside clipped blocks do not hang and are reported', () => {
    const d = createBlankDocument('clip-rings', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -4, 0, 4, 0)]);
    def(d, 'B', [line(d, 'bl', -5, 0, 5, 0), ins(d, 'b-a', 'A', 10, 0), ins(d, 'b-l', 'LEAF', 200, 0)]);
    def(d, 'A', [ins(d, 'a-b', 'B', 20, 20), ins(d, 'a-self', 'A', 25, 20)]);
    def(d, 'TOP', [ins(d, 't-a', 'A', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    d.entities = [ins(d, 'top', 'TOP')];

    const r = countDrawingObjects(d);
    const get = (n: string) => r.items.find((i) => i.key === n);
    expect(get('TOP')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
    expect(get('A')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(get('B')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(get('LEAF')).toBeUndefined();
    expect(r.rings).toContain('A');
    expect(r.warnings.join(' ')).toMatch(/contains itself/);

    d.entities = [ins(d, 'a-top', 'A', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })];
    const r2 = countDrawingObjects(d);
    expect(r2.items.find((i) => i.key === 'B')?.count).toBe(1);
    expect(r2.rings).toContain('A');
  });

  it('dynamic stretch + XCLIP and completely clipped nested child match EXPLODE in COUNT and BOM CSV', () => {
    const clipAround = (cx: number) => rect(cx - 10, -5, cx + 10, 5);
    const runScenario = (scenario: 'moveIn' | 'moveOut' | 'control' | 'emptyChild' | 'emptyChildOuter') => {
      const d = createBlankDocument('parts', 'mm');
      def(d, 'BOLT', [line(d, 'bolt-l', -3, 0, 3, 0)]);
      const empty = scenario.startsWith('empty');
      d.blocks.RAIL = {
        name: 'RAIL',
        basePoint: { x: 0, y: 0 },
        entities: [
          line(d, 'rail-l', -3, 0, 3, 0),
          ins(d, 'bolt-ins', 'BOLT', 100, 0, empty ? { clipPolygon: clipAround(70) } : {}),
        ],
        dynamicParams: [{ id: 'dp-stretch', name: 'L', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } }],
      };
      d.entities = [
        ins(d, 'rail-ins', 'RAIL', 0, 0, {
          dynamicValues: { stretchX: empty || scenario === 'control' ? 0 : 50 },
          clipPolygon: empty
            ? (scenario === 'emptyChild' ? undefined : clipAround(0))
            : clipAround(scenario === 'moveIn' ? 150 : 100),
        }),
      ];
      const exploded = explodeEntity(d.entities[0], d) ?? [];
      const shownBolt = exploded.some((e) => e.type === 'line' && e.p1.x > 50);
      const countBolt = item(d, 'BOLT')?.count ?? 0;
      const csv = bomToCsv(buildBom(d, { groupBy: 'block' }), ['name', 'qty']);
      return { shownBolt, countBolt, bomBolt: bomQty(d, 'BOLT') ?? 0, csvHasBolt: /BOLT,1/.test(csv) };
    };

    // RAIL stretched +50 moves BOLT from x=100 to x=150:
    // - clip [140..160] (moveIn) shows BOLT -> COUNT & BOM CSV must count 1 BOLT
    expect(runScenario('moveIn')).toEqual({ shownBolt: true, countBolt: 1, bomBolt: 1, csvHasBolt: true });
    // - clip [90..110] (moveOut) hides BOLT -> COUNT & BOM CSV must count 0 BOLT
    expect(runScenario('moveOut')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
    // - control (stretch 0, clip [90..110]) shows BOLT -> 1
    expect(runScenario('control')).toEqual({ shownBolt: true, countBolt: 1, bomBolt: 1, csvHasBolt: true });
    // - emptyChild: unclipped RAIL with BOLT clipped completely away by BOLT's own clip -> 0 BOLT
    expect(runScenario('emptyChild')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
    // - emptyChildOuter: clipped RAIL with BOLT clipped completely away -> 0 BOLT
    expect(runScenario('emptyChildOuter')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
  });

  it('grouped BOM, ungrouped BOM, tables and CSV match COUNT and EXPLODE for stretched/flipped copies with inner clips in any order', () => {
    const clipAround = (cx: number) => rect(cx - 10, -5, cx + 10, 5);
    const makePairDoc = (firstStretch: number, secondStretch: number) => {
      const d = createBlankDocument('pair', 'mm');
      layer(d, 'BOLT_L');
      def(d, 'BOLT', [line(d, 'bolt-l', -3, 0, 3, 0, 'BOLT_L')]);
      d.blocks.RAIL = {
        name: 'RAIL',
        basePoint: { x: 0, y: 0 },
        entities: [
          line(d, 'rail-l', -3, 0, 3, 0),
          ins(d, 'bolt-ins', 'BOLT', 100, 0, { clipPolygon: clipAround(100) }),
        ],
        dynamicParams: [{ id: 'dp-stretch', name: 'L', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } }],
      };
      d.entities = [
        ins(d, 'r0', 'RAIL', 0, 0, { dynamicValues: { stretchX: firstStretch } }),
        ins(d, 'r1', 'RAIL', 300, 0, { dynamicValues: { stretchX: secondStretch } }),
      ];
      return d;
    };

    const sumBom = (bom: ReturnType<typeof buildBom>, name: string) =>
      bom.rows.filter((r) => r.values.name === name).reduce((sum, r) => sum + Number(r.values.qty), 0);
    const tableQty = (tbl: ReturnType<typeof bomToTable>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name).reduce((sum, row) => sum + Number(row[1]), 0);
    const csvQty = (csv: string, name: string) =>
      csv.replace(/^\uFEFF/, '').split('\r\n').slice(1)
        .map((r) => r.split(','))
        .filter((cols) => cols[0] === name)
        .reduce((sum, cols) => sum + Number(cols[1]), 0);

    for (const [s0, s1] of [[0, 50], [50, 0]] as const) {
      const d = makePairDoc(s0, s1);
      const explodedBolts = d.entities
        .flatMap((e) => explodeEntity(e, d) ?? [])
        .filter((e) => e.type === 'line' && e.layer === 'BOLT_L').length;
      expect(explodedBolts, `order [${s0},${s1}] EXPLODE`).toBe(1);
      expect(item(d, 'BOLT')?.count ?? 0, `order [${s0},${s1}] COUNT`).toBe(1);

      const bomGrouped = buildBom(d, { groupBy: 'block' });
      const bomDefault = buildBom(d, { groupBy: 'blockAndAttributes' });
      const bomNone = buildBom(d, { groupBy: 'none' });
      expect(sumBom(bomGrouped, 'BOLT'), `order [${s0},${s1}] BOM grouped`).toBe(1);
      expect(sumBom(bomDefault, 'BOLT'), `order [${s0},${s1}] BOM blockAndAttributes`).toBe(1);
      expect(sumBom(bomNone, 'BOLT'), `order [${s0},${s1}] BOM none`).toBe(1);
      expect(tableQty(bomToTable(bomGrouped, ['name', 'qty'], d, { x: 0, y: 0 }), 'BOLT'), `order [${s0},${s1}] BOM table`).toBe(1);
      expect(csvQty(bomToCsv(bomGrouped, ['name', 'qty'], ','), 'BOLT'), `order [${s0},${s1}] BOM grouped CSV`).toBe(1);
      expect(csvQty(bomToCsv(bomNone, ['name', 'qty'], ','), 'BOLT'), `order [${s0},${s1}] BOM none CSV`).toBe(1);
    }

    // Same invariance when one copy is dynamically flipped (flipX) and the other is not, in both orders.
    for (const [f0, f1] of [[false, true], [true, false]] as const) {
      const d = makePairDoc(0, 0);
      d.entities = [
        ins(d, 'r0', 'RAIL', 0, 0, { dynamicValues: { flipX: f0 } }),
        ins(d, 'r1', 'RAIL', 300, 0, { dynamicValues: { flipX: f1 } }),
      ];
      const explodedBolts = d.entities
        .flatMap((e) => explodeEntity(e, d) ?? [])
        .filter((e) => e.type === 'line' && e.layer === 'BOLT_L').length;
      const bomGrouped = buildBom(d, { groupBy: 'block' });
      const bomNone = buildBom(d, { groupBy: 'none' });
      expect(item(d, 'BOLT')?.count ?? 0, `flip [${f0},${f1}] COUNT`).toBe(explodedBolts);
      expect(sumBom(bomGrouped, 'BOLT'), `flip [${f0},${f1}] BOM grouped`).toBe(explodedBolts);
      expect(sumBom(bomNone, 'BOLT'), `flip [${f0},${f1}] BOM none`).toBe(explodedBolts);
      expect(csvQty(bomToCsv(bomGrouped, ['name', 'qty'], ','), 'BOLT'), `flip [${f0},${f1}] CSV`).toBe(explodedBolts);
    }
  });

  it('seeded random multi-level clipped dynamic blocks (stretch, flip, mirror, visibility, multiple copies) match EXPLODE in COUNT, BOM, tables and CSV in any order', () => {
    // Fixed deterministic LCG PRNG so every run tests the exact same 30 tricky drawings.
    let seed = 20261225;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
    const sumBom = (bom: ReturnType<typeof buildBom>, name: string) =>
      bom.rows.filter((r) => r.values.name === name).reduce((sum, r) => sum + Number(r.values.qty), 0);
    const tableQty = (tbl: ReturnType<typeof bomToTable>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name).reduce((sum, row) => sum + Number(row[1]), 0);
    const csvQty = (csv: string, name: string) =>
      csv.replace(/^\uFEFF/, '').split('\r\n').slice(1)
        .map((r) => r.split(','))
        .filter((cols) => cols[0] === name)
        .reduce((sum, cols) => sum + Number(cols[1]), 0);
    const countTableQty = (tbl: ReturnType<typeof createCountTableEntity>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name && row[1] === 'Block').reduce((sum, row) => sum + Number(row[2]), 0);

    for (let trial = 0; trial < 30; trial++) {
      const d = createBlankDocument(`fuzz-${trial}`, 'mm');
      // Leaf block LEAF_A and LEAF_B each have one distinctive layer ('LEAF_A' / 'LEAF_B') so EXPLODE proves exact survival.
      layer(d, 'LEAF_A');
      layer(d, 'LEAF_B');
      def(d, 'LEAF_A', [line(d, 'la', -2, 0, 2, 0, 'LEAF_A')]);
      def(d, 'LEAF_B', [line(d, 'lb', -2, 0, 2, 0, 'LEAF_B')]);

      // Mid block SUB has 2 leaves at x=20 and x=80, optional dynamic stretch, optional visibility states, optional child clip.
      const subLeafAClip = rand() < 0.35 ? rect(pick([-30, 10, 50]), -10, pick([0, 30, 90]), 10) : undefined;
      const subLeafBClip = rand() < 0.35 ? rect(pick([10, 70, 120]), -10, pick([40, 90, 140]), 10) : undefined;
      const subEnts: CadEntity[] = [
        line(d, 'sub-base', -2, -20, 2, -20),
        ins(d, 'sub-a', 'LEAF_A', 20, 0, subLeafAClip ? { clipPolygon: subLeafAClip } : {}),
        ins(d, 'sub-b', 'LEAF_B', 80, 0, subLeafBClip ? { clipPolygon: subLeafBClip } : {}),
      ];
      d.blocks.SUB = {
        name: 'SUB',
        basePoint: { x: 0, y: 0 },
        entities: subEnts,
        dynamicParams: [
          { id: 'sp', name: 'S', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } },
          { id: 'vp', name: 'V', kind: 'visibility', states: { Both: [0, 1, 2], OnlyA: [0, 1], OnlyB: [0, 2] }, position: { x: 0, y: 0 } },
        ],
      };

      // Top block ASSY has 2 copies of SUB with independent stretch/flip/visibility/clip + 1 direct LEAF_A.
      const sub1Clip = rand() < 0.45 ? rect(pick([-10, 10, 60]), -30, pick([50, 110, 170]), 30) : undefined;
      const sub2Clip = rand() < 0.45 ? rect(pick([190, 210, 260]), -30, pick([250, 310, 370]), 30) : undefined;
      const assyEnts: CadEntity[] = [
        line(d, 'assy-base', -5, -50, 5, -50),
        ins(d, 'assy-sub1', 'SUB', 0, 0, {
          scaleX: pick([1, -1]),
          scaleY: 1,
          rotation: pick([0, Math.PI / 2]),
          dynamicValues: {
            stretchX: pick([0, 40]),
            flipX: rand() < 0.4,
            visibilityState: pick(['Both', 'OnlyA', 'OnlyB']),
          },
          ...(sub1Clip ? { clipPolygon: sub1Clip } : {}),
        }),
        ins(d, 'assy-sub2', 'SUB', 200, 0, {
          scaleX: pick([1, -1]),
          scaleY: 1,
          dynamicValues: {
            stretchX: pick([0, 30]),
            flipY: rand() < 0.4,
            visibilityState: pick(['Both', 'OnlyA', 'OnlyB']),
          },
          ...(sub2Clip ? { clipPolygon: sub2Clip } : {}),
        }),
        ins(d, 'assy-direct-a', 'LEAF_A', 120, 0),
      ];
      d.blocks.ASSY = {
        name: 'ASSY',
        basePoint: { x: 0, y: 0 },
        entities: assyEnts,
        dynamicParams: [
          { id: 'ap', name: 'AL', kind: 'stretch', axis: 'x', position: { x: 100, y: 0 } },
          { id: 'av', name: 'AV', kind: 'visibility', states: { Full: [0, 1, 2, 3], Half: [0, 1, 3] }, position: { x: 0, y: 0 } },
        ],
      };

      // Place 3 copies of ASSY at model space: mix of clipped and unclipped, stretched and unstretched, flipped, mirrored, visibility states.
      const mkTop = (id: string, x0: number, forceUnclipped = false) => {
        const cx = x0 + pick([20, 80, 150, 260]);
        const clip = !forceUnclipped && rand() < 0.5 ? rect(cx - 75, -80, cx + 75, 80) : undefined;
        return ins(d, id, 'ASSY', x0, 0, {
          scaleX: pick([1, -1]),
          scaleY: pick([1, -1]),
          rotation: pick([0, Math.PI / 2, Math.PI]),
          dynamicValues: {
            stretchX: pick([0, 50]),
            flipX: rand() < 0.35,
            visibilityState: pick(['Full', 'Half']),
          },
          ...(clip ? { clipPolygon: clip } : {}),
        });
      };
      const baseEntities = [mkTop('top-1', 0, true), mkTop('top-2', 600, true), mkTop('top-3', 1200, false)];

      const explodeAll = (ents: readonly CadEntity[]): CadEntity[] => {
        const out: CadEntity[] = [];
        for (const e of ents) {
          if (e.type === 'insert') {
            const sub = explodeEntity(e, d) ?? [];
            out.push(...explodeAll(sub));
          } else {
            out.push(e);
          }
        }
        return out;
      };

      // Check both forward and reversed entity order so host-grouping can never depend on which copy comes first.
      for (const [ordName, ordered] of [['fwd', baseEntities], ['rev', [...baseEntities].reverse()]] as const) {
        d.entities = ordered;
        const exploded = explodeAll(d.entities);
        const wantA = exploded.filter((e) => e.type === 'line' && e.layer === 'LEAF_A').length;
        const wantB = exploded.filter((e) => e.type === 'line' && e.layer === 'LEAF_B').length;

        const bomBlock = buildBom(d, { groupBy: 'block' });
        const bomAttr = buildBom(d, { groupBy: 'blockAndAttributes' });
        const bomNone = buildBom(d, { groupBy: 'none' });
        const bomTbl = bomToTable(bomBlock, ['name', 'qty'], d, { x: 0, y: 0 });
        const bomCsvStr = bomToCsv(bomBlock, ['name', 'qty'], ',');
        const bomNoneCsvStr = bomToCsv(bomNone, ['name', 'qty'], ',');
        const cntTbl = createCountTableEntity(d, { x: 0, y: 0 });

        for (const [leaf, want] of [['LEAF_A', wantA], ['LEAF_B', wantB]] as const) {
          const tag = `trial ${trial} (${ordName}) ${leaf}`;
          expect(item(d, leaf)?.count ?? 0, `${tag} COUNT`).toBe(want);
          expect(countTableQty(cntTbl, leaf), `${tag} COUNT table`).toBe(want);
          expect(sumBom(bomBlock, leaf), `${tag} BOM block`).toBe(want);
          expect(sumBom(bomAttr, leaf), `${tag} BOM blockAndAttributes`).toBe(want);
          expect(sumBom(bomNone, leaf), `${tag} BOM none`).toBe(want);
          expect(tableQty(bomTbl, leaf), `${tag} BOM table`).toBe(want);
          expect(csvQty(bomCsvStr, leaf), `${tag} BOM block CSV`).toBe(want);
          expect(csvQty(bomNoneCsvStr, leaf), `${tag} BOM none CSV`).toBe(want);
        }
      }
    }
  });

  it('reuses memoized clipped-nested block counts across many copies (sub-linear scaling)', () => {
    const makeDoc = (copies: number) => {
      const d = createBlankDocument('large-clipped', 'mm');
      def(d, 'LEAF', [
        { ...base(d), id: 'lf', type: 'line', layer: '0', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } } as CadEntity,
      ]);
      def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 20, 20), ins(d, 'm-l2', 'LEAF', 200, 20)]);
      def(d, 'TOP', [
        ins(d, 't-m', 'MID', 0, 0, {
          clipPolygon: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: 0, y: 60 }],
        }),
      ]);
      for (let i = 0; i < copies; i++) d.entities.push(ins(d, `top${i}`, 'TOP', i * 500));
      return d;
    };
    const small = makeDoc(50);
    const large = makeDoc(10_000);
    // Warm up JIT on small first
    expect(item(small, 'LEAF')?.count).toBe(50);
    const t0 = performance.now();
    const sCount = item(small, 'LEAF')!;
    const sBom = bomQty(small, 'LEAF');
    const dtSmall = Math.max(0.5, performance.now() - t0);
    const t1 = performance.now();
    const lCount = item(large, 'LEAF')!;
    const lBom = bomQty(large, 'LEAF');
    const dtLarge = performance.now() - t1;
    expect(sCount.count).toBe(50);
    expect(sBom).toBe(50);
    expect(lCount.count).toBe(10_000);
    expect(lBom).toBe(10_000);
    // 200x more copies should not scale by 200x because TOP's clipped MID is evaluated once and reused.
    expect(dtLarge).toBeLessThan(Math.max(dtSmall * 80, 1500));
  });
});

describe('Clipped blocks: COUNT and BOM match canvas and EXPLODE at every nesting level', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
  ];
  const line = (doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, lyr = '0'): CadEntity =>
    ({ ...base(doc), id, layer: lyr, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

  it('clipped MID inside unclipped TOP counts only the LEAF kept by the clip (COUNT and BOM)', () => {
    const d = createBlankDocument('nested-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -10, 0, 10, 0)]);
    def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 25, 25), ins(d, 'm-l2', 'LEAF', 200, 25)]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    const top = ins(d, 'top', 'TOP', 100, 100);
    d.entities.push(top);

    const explodedLines = (explodeEntity(top, d) ?? []).filter((e) => e.type === 'line');
    expect(explodedLines).toHaveLength(1);
    expect(item(d, 'TOP')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
    expect(item(d, 'MID')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(item(d, 'LEAF')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(bomQty(d, 'TOP')).toBe(1);
    expect(bomQty(d, 'MID')).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);
  });

  it('top-level clipped and unclipped copies of the same block on the same layer are counted independently', () => {
    const d = createBlankDocument('mixed-top-clip', 'mm');
    def(d, 'STOOL', [line(d, 's', -10, 0, 10, 0)]);
    def(d, 'ISLAND', [ins(d, 's1', 'STOOL', 20, 0), ins(d, 's2', 'STOOL', 100, 0), ins(d, 's3', 'STOOL', 200, 0)]);
    d.entities.push(
      ins(d, 'i-full', 'ISLAND', 0, 0),
      ins(d, 'i-clip', 'ISLAND', 0, 500, { clipPolygon: rect(-5, 480, 50, 520) }),
    );
    expect(item(d, 'ISLAND')).toMatchObject({ count: 2, looseCount: 2, nestedCount: 0 });
    expect(item(d, 'STOOL')).toMatchObject({ count: 4, looseCount: 0, nestedCount: 4 });
    expect(bomQty(d, 'STOOL')).toBe(4);
  });

  it('multi-level clipped inside clipped (3 levels) counts only leaves surviving all clips', () => {
    const d = createBlankDocument('clip-in-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -4, 0, 4, 0)]);
    def(d, 'SUB', [
      ins(d, 'l-in', 'LEAF', 20, 20),       // inside SUB, MID, TOP
      ins(d, 'l-out-sub', 'LEAF', 80, 20),  // outside SUB clip (0..50)
      ins(d, 'l-out-mid', 'LEAF', 40, 20),  // inside SUB clip (0..50), outside MID clip (0..30)
      ins(d, 'l-out-top', 'LEAF', 20, 40),  // inside SUB (y<=50) & MID (y<=50), outside TOP clip (y<=30)
    ]);
    def(d, 'MID', [ins(d, 'm-s', 'SUB', 0, 0, { clipPolygon: rect(0, 0, 50, 50) })]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 30, 50) })]);
    const top = ins(d, 'top', 'TOP', 0, 0, { clipPolygon: rect(0, 0, 100, 30) });
    d.entities.push(top);

    const explodedLines = (explodeEntity(top, d) ?? []).filter((e) => e.type === 'line');
    expect(explodedLines).toHaveLength(1);
    expect(item(d, 'LEAF')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'SUB')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'MID')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(bomQty(d, 'LEAF')).toBe(1);

    // If TOP's clip only covers the area MID already clipped out, neither MID nor SUB nor LEAF survives.
    const topEmpty = ins(d, 'top-empty', 'TOP', 0, 0, { clipPolygon: rect(35, 0, 90, 50) });
    d.entities = [topEmpty];
    expect(explodeEntity(topEmpty, d)).toHaveLength(0);
    expect(item(d, 'MID')).toBeUndefined();
    expect(item(d, 'SUB')).toBeUndefined();
    expect(item(d, 'LEAF')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBeUndefined();
  });

  it('mirrored and rotated clipped blocks match EXPLODE at top level and when nested', () => {
    const d = createBlankDocument('mirror-rot-clip', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -5, 0, 5, 0)]);
    // In MID local space: l1 at (20, 0), l2 at (80, 0).
    // MID is placed in TOP mirrored (scaleX=-1) at (100, 0): l1 -> (80, 0), l2 -> (20, 0).
    // MID's clip in TOP space is x in [0..50] -> keeps ONLY l2 (at x=20), cuts l1 (at x=80)!
    def(d, 'MID', [ins(d, 'm-l1', 'LEAF', 20, 0), ins(d, 'm-l2', 'LEAF', 80, 0)]);
    def(d, 'TOP', [
      ins(d, 't-m', 'MID', 100, 0, { scaleX: -1, clipPolygon: rect(0, -20, 50, 20) }),
    ]);
    // Place TOP rotated 90 deg and mirrored in Y, plus an outer world clip that keeps (0, -20..0) -> TOP(20,0) rotated 90° is (0, 20), scaleY=-1 -> (0, -20)... let's check directly with explodeEntity!
    const topUnclipped = ins(d, 'top-u', 'TOP', 10, 10, { scaleX: -1, scaleY: 1, rotation: Math.PI / 3 });
    d.entities = [topUnclipped];
    expect((explodeEntity(topUnclipped, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(1);
    expect(item(d, 'LEAF')?.count).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);

    // Now rotate TOP 90 deg around origin: in TOP space l2 is at (20, 0) -> world (0, 20).
    // World clip around (0, 20) keeps it; world clip around (0, 80) cuts it out.
    const topKept = ins(d, 'top-k', 'TOP', 0, 0, { rotation: Math.PI / 2, clipPolygon: rect(-15, 5, 15, 35) });
    d.entities = [topKept];
    expect((explodeEntity(topKept, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(1);
    expect(item(d, 'LEAF')?.count).toBe(1);
    expect(bomQty(d, 'LEAF')).toBe(1);

    const topCut = ins(d, 'top-c', 'TOP', 0, 0, { rotation: Math.PI / 2, clipPolygon: rect(-15, 65, 15, 95) });
    d.entities = [topCut];
    expect((explodeEntity(topCut, d) ?? []).filter((e) => e.type === 'line')).toHaveLength(0);
    expect(item(d, 'LEAF')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBeUndefined();
  });

  it('off, frozen and hidden layers inside clipped blocks are excluded unless includeHidden is set', () => {
    const d = createBlankDocument('clip-layers', 'mm');
    layer(d, 'OFF', { visible: false });
    layer(d, 'FROZEN', { frozen: true });
    def(d, 'LEAF', [line(d, 'lf', -5, 0, 5, 0)]);
    // LEAF_MIXED has visible geometry OUTSIDE the clip and off-layer geometry INSIDE the clip.
    def(d, 'LEAF_MIXED', [line(d, 'vis-out', 150, 0, 170, 0, '0'), line(d, 'off-in', -5, 0, 5, 0, 'OFF')]);
    def(d, 'MID', [
      ins(d, 'l-vis', 'LEAF', 20, 20),
      { ...ins(d, 'l-off', 'LEAF', 25, 20), layer: 'OFF' } as InsertEntity,
      { ...ins(d, 'l-frz', 'LEAF', 30, 20), layer: 'FROZEN' } as InsertEntity,
      ins(d, 'l-hid', 'LEAF', 35, 20, { visible: false }),
      ins(d, 'l-out', 'LEAF', 200, 20),
      ins(d, 'l-mix', 'LEAF_MIXED', 20, 20),
    ]);
    def(d, 'TOP', [ins(d, 't-m', 'MID', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    d.entities = [ins(d, 'top', 'TOP')];

    expect(item(d, 'LEAF')).toMatchObject({ count: 1, nestedCount: 1 });
    expect(item(d, 'LEAF_MIXED')).toBeUndefined();
    expect(bomQty(d, 'LEAF')).toBe(1);
    expect(bomQty(d, 'LEAF_MIXED')).toBeUndefined();
    // With includeHidden, the 3 hidden LEAFs inside the clip + the visible one = 4 (the clipped-out l-out still stays excluded!),
    // and LEAF_MIXED's off-layer line inside the clip makes it count as 1.
    expect(bomQty(d, 'LEAF', { includeHidden: true })).toBe(4);
    expect(bomQty(d, 'LEAF_MIXED', { includeHidden: true })).toBe(1);
  });

  it('self-referencing rings inside clipped blocks do not hang and are reported', () => {
    const d = createBlankDocument('clip-rings', 'mm');
    def(d, 'LEAF', [line(d, 'lf', -4, 0, 4, 0)]);
    def(d, 'B', [line(d, 'bl', -5, 0, 5, 0), ins(d, 'b-a', 'A', 10, 0), ins(d, 'b-l', 'LEAF', 200, 0)]);
    def(d, 'A', [ins(d, 'a-b', 'B', 20, 20), ins(d, 'a-self', 'A', 25, 20)]);
    def(d, 'TOP', [ins(d, 't-a', 'A', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })]);
    d.entities = [ins(d, 'top', 'TOP')];

    const r = countDrawingObjects(d);
    const get = (n: string) => r.items.find((i) => i.key === n);
    expect(get('TOP')).toMatchObject({ count: 1, looseCount: 1, nestedCount: 0 });
    expect(get('A')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(get('B')).toMatchObject({ count: 1, looseCount: 0, nestedCount: 1 });
    expect(get('LEAF')).toBeUndefined();
    expect(r.rings).toContain('A');
    expect(r.warnings.join(' ')).toMatch(/contains itself/);

    // Top-level clipped ring also reports ring and terminates.
    d.entities = [ins(d, 'a-top', 'A', 0, 0, { clipPolygon: rect(0, 0, 60, 60) })];
    const r2 = countDrawingObjects(d);
    expect(r2.items.find((i) => i.key === 'B')?.count).toBe(1);
    expect(r2.rings).toContain('A');
  });

  it('dynamic stretch + XCLIP and completely clipped nested child match EXPLODE in COUNT and BOM CSV', () => {
    const clipAround = (cx: number) => rect(cx - 10, -5, cx + 10, 5);
    const runScenario = (scenario: 'moveIn' | 'moveOut' | 'control' | 'emptyChild' | 'emptyChildOuter') => {
      const d = createBlankDocument('parts', 'mm');
      def(d, 'BOLT', [line(d, 'bolt-l', -3, 0, 3, 0)]);
      const empty = scenario.startsWith('empty');
      d.blocks.RAIL = {
        name: 'RAIL',
        basePoint: { x: 0, y: 0 },
        entities: [
          line(d, 'rail-l', -3, 0, 3, 0),
          ins(d, 'bolt-ins', 'BOLT', 100, 0, empty ? { clipPolygon: clipAround(70) } : {}),
        ],
        dynamicParams: [{ id: 'dp-stretch', name: 'L', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } }],
      };
      d.entities = [
        ins(d, 'rail-ins', 'RAIL', 0, 0, {
          dynamicValues: { stretchX: empty || scenario === 'control' ? 0 : 50 },
          clipPolygon: empty
            ? (scenario === 'emptyChild' ? undefined : clipAround(0))
            : clipAround(scenario === 'moveIn' ? 150 : 100),
        }),
      ];
      const exploded = explodeEntity(d.entities[0], d) ?? [];
      const shownBolt = exploded.some((e) => e.type === 'line' && e.p1.x > 50);
      const countBolt = item(d, 'BOLT')?.count ?? 0;
      const csv = bomToCsv(buildBom(d, { groupBy: 'block' }), ['name', 'qty']);
      return { shownBolt, countBolt, bomBolt: bomQty(d, 'BOLT') ?? 0, csvHasBolt: /BOLT,1/.test(csv) };
    };

    // RAIL stretched +50 moves BOLT from x=100 to x=150:
    // - clip [140..160] (moveIn) shows BOLT -> COUNT & BOM CSV must count 1 BOLT
    expect(runScenario('moveIn')).toEqual({ shownBolt: true, countBolt: 1, bomBolt: 1, csvHasBolt: true });
    // - clip [90..110] (moveOut) hides BOLT -> COUNT & BOM CSV must count 0 BOLT
    expect(runScenario('moveOut')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
    // - control (stretch 0, clip [90..110]) shows BOLT -> 1
    expect(runScenario('control')).toEqual({ shownBolt: true, countBolt: 1, bomBolt: 1, csvHasBolt: true });
    // - emptyChild: unclipped RAIL with BOLT clipped completely away by BOLT's own clip -> 0 BOLT
    expect(runScenario('emptyChild')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
    // - emptyChildOuter: clipped RAIL with BOLT clipped completely away -> 0 BOLT
    expect(runScenario('emptyChildOuter')).toEqual({ shownBolt: false, countBolt: 0, bomBolt: 0, csvHasBolt: false });
  });

  it('grouped BOM, ungrouped BOM, tables and CSV match COUNT and EXPLODE for stretched/flipped copies with inner clips in any order', () => {
    const clipAround = (cx: number) => rect(cx - 10, -5, cx + 10, 5);
    const makePairDoc = (firstStretch: number, secondStretch: number) => {
      const d = createBlankDocument('pair', 'mm');
      layer(d, 'BOLT_L');
      def(d, 'BOLT', [line(d, 'bolt-l', -3, 0, 3, 0, 'BOLT_L')]);
      d.blocks.RAIL = {
        name: 'RAIL',
        basePoint: { x: 0, y: 0 },
        entities: [
          line(d, 'rail-l', -3, 0, 3, 0),
          ins(d, 'bolt-ins', 'BOLT', 100, 0, { clipPolygon: clipAround(100) }),
        ],
        dynamicParams: [{ id: 'dp-stretch', name: 'L', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } }],
      };
      d.entities = [
        ins(d, 'r0', 'RAIL', 0, 0, { dynamicValues: { stretchX: firstStretch } }),
        ins(d, 'r1', 'RAIL', 300, 0, { dynamicValues: { stretchX: secondStretch } }),
      ];
      return d;
    };

    const sumBom = (bom: ReturnType<typeof buildBom>, name: string) =>
      bom.rows.filter((r) => r.values.name === name).reduce((sum, r) => sum + Number(r.values.qty), 0);
    const tableQty = (tbl: ReturnType<typeof bomToTable>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name).reduce((sum, row) => sum + Number(row[1]), 0);
    const csvQty = (csv: string, name: string) =>
      csv.replace(/^\uFEFF/, '').split('\r\n').slice(1)
        .map((r) => r.split(','))
        .filter((cols) => cols[0] === name)
        .reduce((sum, cols) => sum + Number(cols[1]), 0);

    for (const [s0, s1] of [[0, 50], [50, 0]] as const) {
      const d = makePairDoc(s0, s1);
      const explodedBolts = d.entities
        .flatMap((e) => explodeEntity(e, d) ?? [])
        .filter((e) => e.type === 'line' && e.layer === 'BOLT_L').length;
      expect(explodedBolts, `order [${s0},${s1}] EXPLODE`).toBe(1);
      expect(item(d, 'BOLT')?.count ?? 0, `order [${s0},${s1}] COUNT`).toBe(1);

      const bomGrouped = buildBom(d, { groupBy: 'block' });
      const bomDefault = buildBom(d, { groupBy: 'blockAndAttributes' });
      const bomNone = buildBom(d, { groupBy: 'none' });
      expect(sumBom(bomGrouped, 'BOLT'), `order [${s0},${s1}] BOM grouped`).toBe(1);
      expect(sumBom(bomDefault, 'BOLT'), `order [${s0},${s1}] BOM blockAndAttributes`).toBe(1);
      expect(sumBom(bomNone, 'BOLT'), `order [${s0},${s1}] BOM none`).toBe(1);
      expect(tableQty(bomToTable(bomGrouped, ['name', 'qty'], d, { x: 0, y: 0 }), 'BOLT'), `order [${s0},${s1}] BOM table`).toBe(1);
      expect(csvQty(bomToCsv(bomGrouped, ['name', 'qty'], ','), 'BOLT'), `order [${s0},${s1}] BOM grouped CSV`).toBe(1);
      expect(csvQty(bomToCsv(bomNone, ['name', 'qty'], ','), 'BOLT'), `order [${s0},${s1}] BOM none CSV`).toBe(1);
    }

    // Same invariance when one copy is dynamically flipped (flipX) and the other is not, in both orders.
    for (const [f0, f1] of [[false, true], [true, false]] as const) {
      const d = makePairDoc(0, 0);
      d.entities = [
        ins(d, 'r0', 'RAIL', 0, 0, { dynamicValues: { flipX: f0 } }),
        ins(d, 'r1', 'RAIL', 300, 0, { dynamicValues: { flipX: f1 } }),
      ];
      const explodedBolts = d.entities
        .flatMap((e) => explodeEntity(e, d) ?? [])
        .filter((e) => e.type === 'line' && e.layer === 'BOLT_L').length;
      const bomGrouped = buildBom(d, { groupBy: 'block' });
      const bomNone = buildBom(d, { groupBy: 'none' });
      expect(item(d, 'BOLT')?.count ?? 0, `flip [${f0},${f1}] COUNT`).toBe(explodedBolts);
      expect(sumBom(bomGrouped, 'BOLT'), `flip [${f0},${f1}] BOM grouped`).toBe(explodedBolts);
      expect(sumBom(bomNone, 'BOLT'), `flip [${f0},${f1}] BOM none`).toBe(explodedBolts);
      expect(csvQty(bomToCsv(bomGrouped, ['name', 'qty'], ','), 'BOLT'), `flip [${f0},${f1}] CSV`).toBe(explodedBolts);
    }
  });

  it('seeded random multi-level clipped dynamic blocks (stretch, flip, mirror, visibility, multiple copies) match EXPLODE in COUNT, BOM, tables and CSV in any order', () => {
    // Fixed deterministic LCG PRNG so every run tests the exact same 30 tricky drawings.
    let seed = 20261225;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
    const sumBom = (bom: ReturnType<typeof buildBom>, name: string) =>
      bom.rows.filter((r) => r.values.name === name).reduce((sum, r) => sum + Number(r.values.qty), 0);
    const tableQty = (tbl: ReturnType<typeof bomToTable>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name).reduce((sum, row) => sum + Number(row[1]), 0);
    const csvQty = (csv: string, name: string) =>
      csv.replace(/^\uFEFF/, '').split('\r\n').slice(1)
        .map((r) => r.split(','))
        .filter((cols) => cols[0] === name)
        .reduce((sum, cols) => sum + Number(cols[1]), 0);
    const countTableQty = (tbl: ReturnType<typeof createCountTableEntity>, name: string) =>
      tbl.cells.slice(1).filter((row) => row[0] === name && row[1] === 'Block').reduce((sum, row) => sum + Number(row[2]), 0);

    for (let trial = 0; trial < 30; trial++) {
      const d = createBlankDocument(`fuzz-${trial}`, 'mm');
      // Leaf block LEAF_A and LEAF_B each have one distinctive layer ('LEAF_A' / 'LEAF_B') so EXPLODE proves exact survival.
      layer(d, 'LEAF_A');
      layer(d, 'LEAF_B');
      def(d, 'LEAF_A', [line(d, 'la', -2, 0, 2, 0, 'LEAF_A')]);
      def(d, 'LEAF_B', [line(d, 'lb', -2, 0, 2, 0, 'LEAF_B')]);

      // Mid block SUB has 2 leaves at x=20 and x=80, optional dynamic stretch, optional visibility states, optional child clip.
      const subLeafAClip = rand() < 0.35 ? rect(pick([-30, 10, 50]), -10, pick([0, 30, 90]), 10) : undefined;
      const subLeafBClip = rand() < 0.35 ? rect(pick([10, 70, 120]), -10, pick([40, 90, 140]), 10) : undefined;
      const subEnts: CadEntity[] = [
        line(d, 'sub-base', -2, -20, 2, -20),
        ins(d, 'sub-a', 'LEAF_A', 20, 0, subLeafAClip ? { clipPolygon: subLeafAClip } : {}),
        ins(d, 'sub-b', 'LEAF_B', 80, 0, subLeafBClip ? { clipPolygon: subLeafBClip } : {}),
      ];
      d.blocks.SUB = {
        name: 'SUB',
        basePoint: { x: 0, y: 0 },
        entities: subEnts,
        dynamicParams: [
          { id: 'sp', name: 'S', kind: 'stretch', axis: 'x', position: { x: 50, y: 0 } },
          { id: 'vp', name: 'V', kind: 'visibility', states: { Both: [0, 1, 2], OnlyA: [0, 1], OnlyB: [0, 2] }, position: { x: 0, y: 0 } },
        ],
      };

      // Top block ASSY has 2 copies of SUB with independent stretch/flip/visibility/clip + 1 direct LEAF_A.
      const sub1Clip = rand() < 0.45 ? rect(pick([-10, 10, 60]), -30, pick([50, 110, 170]), 30) : undefined;
      const sub2Clip = rand() < 0.45 ? rect(pick([190, 210, 260]), -30, pick([250, 310, 370]), 30) : undefined;
      const assyEnts: CadEntity[] = [
        line(d, 'assy-base', -5, -50, 5, -50),
        ins(d, 'assy-sub1', 'SUB', 0, 0, {
          scaleX: pick([1, -1]),
          scaleY: 1,
          rotation: pick([0, Math.PI / 2]),
          dynamicValues: {
            stretchX: pick([0, 40]),
            flipX: rand() < 0.4,
            visibilityState: pick(['Both', 'OnlyA', 'OnlyB']),
          },
          ...(sub1Clip ? { clipPolygon: sub1Clip } : {}),
        }),
        ins(d, 'assy-sub2', 'SUB', 200, 0, {
          scaleX: pick([1, -1]),
          scaleY: 1,
          dynamicValues: {
            stretchX: pick([0, 30]),
            flipY: rand() < 0.4,
            visibilityState: pick(['Both', 'OnlyA', 'OnlyB']),
          },
          ...(sub2Clip ? { clipPolygon: sub2Clip } : {}),
        }),
        ins(d, 'assy-direct-a', 'LEAF_A', 120, 0),
      ];
      d.blocks.ASSY = {
        name: 'ASSY',
        basePoint: { x: 0, y: 0 },
        entities: assyEnts,
        dynamicParams: [
          { id: 'ap', name: 'AL', kind: 'stretch', axis: 'x', position: { x: 100, y: 0 } },
          { id: 'av', name: 'AV', kind: 'visibility', states: { Full: [0, 1, 2, 3], Half: [0, 1, 3] }, position: { x: 0, y: 0 } },
        ],
      };

      // Place 3 copies of ASSY at model space: mix of clipped and unclipped, stretched and unstretched, flipped, mirrored, visibility states.
      const mkTop = (id: string, x0: number, forceUnclipped = false) => {
        const cx = x0 + pick([20, 80, 150, 260]);
        const clip = !forceUnclipped && rand() < 0.5 ? rect(cx - 75, -80, cx + 75, 80) : undefined;
        return ins(d, id, 'ASSY', x0, 0, {
          scaleX: pick([1, -1]),
          scaleY: pick([1, -1]),
          rotation: pick([0, Math.PI / 2, Math.PI]),
          dynamicValues: {
            stretchX: pick([0, 50]),
            flipX: rand() < 0.35,
            visibilityState: pick(['Full', 'Half']),
          },
          ...(clip ? { clipPolygon: clip } : {}),
        });
      };
      const baseEntities = [mkTop('top-1', 0, true), mkTop('top-2', 600, true), mkTop('top-3', 1200, false)];

      const explodeAll = (ents: readonly CadEntity[]): CadEntity[] => {
        const out: CadEntity[] = [];
        for (const e of ents) {
          if (e.type === 'insert') {
            const sub = explodeEntity(e, d) ?? [];
            out.push(...explodeAll(sub));
          } else {
            out.push(e);
          }
        }
        return out;
      };

      // Check both forward and reversed entity order so host-grouping can never depend on which copy comes first.
      for (const [ordName, ordered] of [['fwd', baseEntities], ['rev', [...baseEntities].reverse()]] as const) {
        d.entities = ordered;
        const exploded = explodeAll(d.entities);
        const wantA = exploded.filter((e) => e.type === 'line' && e.layer === 'LEAF_A').length;
        const wantB = exploded.filter((e) => e.type === 'line' && e.layer === 'LEAF_B').length;

        const bomBlock = buildBom(d, { groupBy: 'block' });
        const bomAttr = buildBom(d, { groupBy: 'blockAndAttributes' });
        const bomNone = buildBom(d, { groupBy: 'none' });
        const bomTbl = bomToTable(bomBlock, ['name', 'qty'], d, { x: 0, y: 0 });
        const bomCsvStr = bomToCsv(bomBlock, ['name', 'qty'], ',');
        const bomNoneCsvStr = bomToCsv(bomNone, ['name', 'qty'], ',');
        const cntTbl = createCountTableEntity(d, { x: 0, y: 0 });

        for (const [leaf, want] of [['LEAF_A', wantA], ['LEAF_B', wantB]] as const) {
          const tag = `trial ${trial} (${ordName}) ${leaf}`;
          expect(item(d, leaf)?.count ?? 0, `${tag} COUNT`).toBe(want);
          expect(countTableQty(cntTbl, leaf), `${tag} COUNT table`).toBe(want);
          expect(sumBom(bomBlock, leaf), `${tag} BOM block`).toBe(want);
          expect(sumBom(bomAttr, leaf), `${tag} BOM blockAndAttributes`).toBe(want);
          expect(sumBom(bomNone, leaf), `${tag} BOM none`).toBe(want);
          expect(tableQty(bomTbl, leaf), `${tag} BOM table`).toBe(want);
          expect(csvQty(bomCsvStr, leaf), `${tag} BOM block CSV`).toBe(want);
          expect(csvQty(bomNoneCsvStr, leaf), `${tag} BOM none CSV`).toBe(want);
        }
      }
    }
  });
});
