import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';

/**
 * An opened DXF or DWG keeps the layers it came with. Desk2D's starter layers (DIMENSIONS, CENTER, HIDDEN, HATCH,
 * TEXT) are only added when the file had them or something uses them. Layer 0 and DEFPOINTS stay. New drawings keep all.
 */
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const names = (d: CadDocument) => d.layers.map(l => l.name).sort();

/** A drawing from another program: layer 0 and WALLS only. */
function foreign(extra: (d: CadDocument) => void = () => {}): CadDocument {
  const d = createBlankDocument('Foreign', 'mm');
  d.layers = [d.layers[0], { ...d.layers[0], name: 'WALLS', color: '#ff0000' }];
  d.entities.push({ ...base, layer: 'WALLS', id: 'w', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity);
  extra(d);
  return d;
}
const asDxf = (d: CadDocument) => parseDxf(writeDxf(d), d.name);
const asDwg = async (d: CadDocument) => (await parseDwg(serializeDrawingDwg(d).bytes, d.name + '.dwg')).doc;

describe('layers of an opened drawing', () => {
  it('gets no starter layers it did not have, also after saving and opening twice in DXF and DWG', async () => {
    const expected = ['0', 'DEFPOINTS', 'WALLS'];
    let dxf = foreign();
    let dwg = foreign();
    for (let pass = 1; pass <= 2; pass++) {
      dxf = asDxf(dxf);
      expect(names(dxf), 'DXF pass ' + pass).toEqual(expected);
      dwg = await asDwg(dwg);
      expect(names(dwg), 'DWG pass ' + pass).toEqual(expected);
    }
    // DXF → DWG → DXF keeps the same set.
    expect(names(asDxf(await asDwg(asDxf(foreign()))))).toEqual(expected);
  });

  it('keeps a starter layer the file has or that an object uses, also inside a block', async () => {
    const d = foreign(doc => {
      doc.layers.push({ ...doc.layers[0], name: 'TEXT' });
      doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [
        { ...base, layer: 'HATCH', id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } } as CadEntity,
      ] } as CadDocument['blocks'][string];
      doc.layers.push({ ...doc.layers[0], name: 'HATCH' });
      doc.entities.push({ ...base, id: 'i', type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    });
    const expected = ['0', 'DEFPOINTS', 'HATCH', 'TEXT', 'WALLS'];
    expect(names(asDxf(d))).toEqual(expected);
    expect(names(await asDwg(d))).toEqual(expected);
  });

  it('leaves new drawings and Desk2D drawings with all their layers', async () => {
    const all = names(createBlankDocument('New', 'mm'));
    expect(all).toEqual(['0', 'CENTER', 'DEFPOINTS', 'DIMENSIONS', 'HATCH', 'HIDDEN', 'TEXT']);
    const fresh = createBlankDocument('New', 'mm');
    expect(names(asDxf(fresh))).toEqual(all);
    expect(names(await asDwg(fresh))).toEqual(all);
  });
});
