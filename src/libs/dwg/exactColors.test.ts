import { describe, expect, it } from 'vitest';
import { aciToHex, createBlankDocument, hexToClosestAci, makeBaseProps, type CadEntity } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { dwgEntityColor, parseDwg } from './reader';

/**
 * DWG R2000 has only 255 indexed colors. Desk2D writes the nearest index for other programs and keeps the exact
 * color as DESK2D_COLOR XDATA, so a drawing made in Desk2D reopens with the colors the user chose and its DWG save
 * is not lossy. A color changed in another program (a new index) wins over the stored one.
 */
describe('exact colors in DWG', () => {
  it('reopens layer and object colors exactly, and a second save loses nothing', async () => {
    const doc = createBlankDocument('Colors');
    doc.layers.push({ ...doc.layers[1], name: 'Æble/Skilt', color: '#123457' });
    const b = makeBaseProps(doc);
    doc.entities = [
      { ...b, id: 'a', layer: 'DIMENSIONS', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      { ...b, id: 'b', layer: '0', color: '#58a6ff', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 } },
      { ...b, id: 'c', layer: '0', color: '#ff0000', type: 'circle', center: { x: 5, y: 5 }, radius: 2 },
      { ...b, id: 'd', layer: 'Æble/Skilt', type: 'text', position: { x: 0, y: 10 }, text: 'A', height: 2.5, rotation: 0 },
    ] as CadEntity[];
    const first = serializeDrawingDwg(doc);
    expect(first.notices).toEqual([]);
    const back = (await parseDwg(first.bytes, 'Colors.dwg')).doc;
    const layer = (name: string) => back.layers.find(l => l.name === name);
    expect(layer('DIMENSIONS')?.color).toBe('#38bdf8');
    // The writer replaces "/" in layer names; the stored color follows the name it wrote.
    expect(back.layers.find(l => l.name.startsWith('Æble'))?.color).toBe('#123457');
    expect(layer('DIMENSIONS')?.sourceTrueColor).toBeUndefined();
    const lines = back.entities.filter(e => e.type === 'line');
    expect(lines.map(e => e.color)).toEqual(['BYLAYER', '#58a6ff']);
    expect(lines.some(e => e.colorTrueColor)).toBe(false);
    expect(back.entities.find(e => e.type === 'circle')?.color).toBe('#ff0000');
    expect(serializeDrawingDwg(back).notices).toEqual([]);
  });

  it('stops packed R2000 application names at the first zero byte, even within a wide character', () => {
    const colorIndex = hexToClosestAci('#58a6ff');
    const read = (bytes: string) => {
      const appName = new TextDecoder('utf-16le').decode(new TextEncoder().encode(bytes));
      const xdata = [{ appName, value: [{ code: 1000, value: '#58a6ff' }] }];
      return dwgEntityColor({ colorIndex, xdata }).color;
    };
    expect(read('DESK2D_COLOR\0ABC')).toBe('#58a6ff');
    expect(read('DESK2D_COLOR2\0AB')).toBe(aciToHex(colorIndex));
  });

  it('uses the stored color only while the file index is still the nearest, and marks true colors from the file', () => {
    const xdata = [{ appName: 'DESK2D_COLOR', value: [{ code: 1000, value: '#58a6ff' }] }];
    const nearest = hexToClosestAci('#58a6ff');
    expect(dwgEntityColor({ colorIndex: nearest, xdata })).toEqual({ color: '#58a6ff' });
    // Changed to red in another program: the file's color wins.
    expect(dwgEntityColor({ colorIndex: nearest === 1 ? 2 : 1, xdata })).toEqual({ color: aciToHex(nearest === 1 ? 2 : 1) });
    // A true color of the file's own wins too, and is marked as the file's.
    expect(dwgEntityColor({ colorIndex: nearest, color: 0x123457, xdata })).toEqual({ color: '#123457', colorTrueColor: true });
    expect(dwgEntityColor({ colorIndex: 159, color: 0x123457 })).toEqual({ color: '#123457', colorTrueColor: true });
    // A true color equal to its index is just the index.
    expect(dwgEntityColor({ colorIndex: 1, color: parseInt(aciToHex(1).slice(1), 16) })).toEqual({ color: aciToHex(1).toLowerCase() });
    expect(dwgEntityColor({ colorIndex: 256 })).toEqual({ color: 'BYLAYER' });
  });
});
