import { describe, expect, it } from 'vitest';
import {
  BlockDefinition,
  createBlankDocument,
  createWBlockDocument,
  getWBlockModelSpaceAttDefs,
  InsertEntity,
  makeBaseProps,
} from '@core/index';
import { detectDwgVersion, parseDwg, writeDwgR2000 } from './index';

/** WBLOCK writes the same thing App.handleExportWBlock does: createWBlockDocument + model-space field definitions. */
function office() {
  const doc = createBlankDocument('Kontor', 'mm');
  const blk: BlockDefinition = {
    name: 'SKRIVEBORD',
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...makeBaseProps(doc),
        id: 'r',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 1600, y: 0 },
          { x: 1600, y: 800 },
          { x: 0, y: 800 },
        ],
      },
    ],
    attDefs: [{ tag: 'SEAT', prompt: 'Seat no.', defaultValue: '?', position: { x: 800, y: 400 }, height: 120, align: 'center' }],
    dynamicParams: [{ id: 'p1', kind: 'stretch', name: 'Width', position: { x: 1600, y: 400 }, axis: 'x' }],
  };
  doc.blocks.SKRIVEBORD = blk;
  const ins: InsertEntity = {
    ...makeBaseProps(doc),
    id: 't4',
    type: 'insert',
    blockName: 'SKRIVEBORD',
    position: { x: 6000, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    attributes: { SEAT: '4' },
  };
  doc.entities = [ins];
  return doc;
}

describe('WBLOCK → DWG R2000 round-trip', () => {
  it('a block saved as a file is a modern DWG (AC1015) that keeps its fields and dynamic grips', async () => {
    const doc = office();
    const wdoc = createWBlockDocument(doc, { kind: 'block', blockName: 'SKRIVEBORD' });
    const bytes = writeDwgR2000(wdoc, { modelSpaceAttDefs: getWBlockModelSpaceAttDefs(doc, 'SKRIVEBORD') });
    expect(detectDwgVersion(bytes)).toBe('AC1015');

    const res = await parseDwg(bytes, 'SKRIVEBORD.dwg');
    expect(res.version).toBe('AC1015');
    // Geometry of the block is in model space of the new file.
    expect(res.doc.entities.some((e) => e.type === 'polyline')).toBe(true);
    // The block definition travels along with its attribute field and stretch grip.
    const back = res.doc.blocks.SKRIVEBORD;
    expect(back).toBeDefined();
    expect(back.attDefs?.map((a) => a.tag)).toEqual(['SEAT']);
    expect(back.dynamicParams).toEqual([expect.objectContaining({ kind: 'stretch', name: 'Width', axis: 'x', position: { x: 1600, y: 400 } })]);
  });

  it('a WBLOCK of selected objects keeps a block copy with its value and grip, relative to the picked base point', async () => {
    const doc = office();
    const wdoc = createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['t4']), basePoint: { x: 6000, y: 0 }, name: 'part' });
    const res = await parseDwg(writeDwgR2000(wdoc), 'part.dwg');
    expect(res.version).toBe('AC1015');
    const ins = res.doc.entities.find((e): e is InsertEntity => e.type === 'insert');
    expect(ins?.blockName).toBe('SKRIVEBORD');
    expect(ins?.position.x).toBeCloseTo(0, 6);
    expect(ins?.attributes?.SEAT).toBe('4');
    expect(res.doc.blocks.SKRIVEBORD.dynamicParams?.[0].name).toBe('Width');
  });
});
