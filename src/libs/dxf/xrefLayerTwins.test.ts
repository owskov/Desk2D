import { expect, it } from 'vitest';
import { aciToHex, createBlankDocument, makeBaseProps, type CadDocument, type XrefEntity } from '@core/index';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { parseDwg } from '../dwg/reader';
import { serializeDrawingDwg } from '../export/drawingDwg';

/**
 * lag-navne-store-smaa-03: an XREF with the layers "Wall" (red) and "WALL" (green) saved as DXF (as a block, dxf-xref-tab-01)
 * and as DWG comes back with both layers and both colors, twice, and no name of the drawing is written twice.
 */
const twinsIn = (d: CadDocument) => {
  const keys = d.layers.map((l) => l.name.toUpperCase());
  return keys.length - new Set(keys).size;
};

it('twin layers inside an XREF survive Save as DXF and two reopens', async () => {
  const doc = createBlankDocument('Host', 'mm');
  doc.layers = [...doc.layers, { name: 'Wall', color: aciToHex(1), colorAci: 1, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }];
  const line = (id: string, layer: string, y: number) => ({ ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: 0, y }, p2: { x: 10, y } });
  const ref = { ...makeBaseProps(doc), id: 'ref', type: 'xref', name: 'Plan', fileName: 'Plan.dxf',
    position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
    layerOverrides: { Wall: { color: aciToHex(1) }, WALL: { color: aciToHex(3) } },
    entities: [line('a', 'Wall', 0), line('b', 'WALL', 10)] } as unknown as XrefEntity;
  doc.entities = [ref, line('h', 'Wall', 20) as never];
  let d = doc;
  const seen: string[] = [];
  for (let round = 0; round < 2; round++) {
    const text = writeDxf(d, { xrefsAsBlocks: true });
    d = parseDxf(text);
    expect(twinsIn(d)).toBe(0);
    const x = d.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(x?.entities.map((e) => e.layer)).toEqual(['Wall', 'WALL']);
    expect(x.layerOverrides?.Wall?.color).toBe(aciToHex(1));
    expect(x.layerOverrides?.WALL?.color).toBe(aciToHex(3));
    expect(d.entities.find((e) => e.id === 'h' || (e.type === 'line' && (e as never as { p1: { y: number } }).p1.y === 20))?.layer).toBe('Wall');
    seen.push(JSON.stringify(d.layers.map((l) => [l.name, l.colorAci]).sort()));
  }
  expect(seen[1]).toBe(seen[0]);
  let w = doc;
  for (let round = 0; round < 2; round++) {
    w = (await parseDwg(serializeDrawingDwg(w).bytes, 't.dwg')).doc;
    expect(twinsIn(w)).toBe(0);
    const x = w.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(x?.entities.map((e) => e.layer)).toEqual(['Wall', 'WALL']);
    expect(x.layerOverrides?.WALL?.color).toBe(aciToHex(3));
  }
});
