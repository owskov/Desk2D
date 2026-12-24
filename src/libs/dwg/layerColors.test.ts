import { describe, expect, it } from 'vitest';
import { aciToHex, type CadDocument } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from './reader';

/**
 * From DWG 2004 on, LibreDWG-web reports every layer with an indexed (ACI) color as white (0xFFFFFF). Desk2D showed
 * such layers white and, on the next DWG save, wrote them as ACI 7. Only a true-color layer has index 256.
 * Facit: the layer indexes AutoCAD stored in the public corpus files (the same drawing in 2000 to 2013, and the
 * 2018 sample with ACI, true-color, color-book, off and frozen layers).
 */
const fsName = 'node:fs';
const read = async (name: string) => {
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync('test-lab/corpus/public/dwg/' + name));
};
const open = async (name: string) => (await parseDwg(await read(name), name)).doc;
const colors = (doc: CadDocument, names: readonly string[]) =>
  Object.fromEntries(names.map(n => [n, doc.layers.find(l => l.name === n)?.color.toLowerCase()]));

const example = { '0': aciToHex(7), Defpoints: aciToHex(7), 'Tavolo 2': aciToHex(2), 'Tavolo 3': aciToHex(4) };

describe('DWG layer colors', () => {
  it.each([
    'r2000-ac1015-example.dwg', 'r2004-ac1018-example.dwg', 'r2007-ac1021-example.dwg',
    'r2010-ac1024-example.dwg', 'r2013-ac1027-example.dwg',
  ])('reads indexed layers with their own color in %s', async name => {
    const doc = await open(name);
    expect(colors(doc, Object.keys(example))).toEqual(Object.fromEntries(Object.entries(example).map(([k, v]) => [k, v.toLowerCase()])));
  });

  it('reads ACI, true-color, off and frozen layers in DWG 2018', async () => {
    const doc = await open('r2018-ac1032-sample.dwg');
    const want: Record<string, string> = {
      Layer_color_80: aciToHex(80), Layer_Lt_dash: aciToHex(10), Layer2: aciToHex(65), Layer1: aciToHex(7),
      Layer_Off: aciToHex(7), Layer_Freeze: aciToHex(7),
      Layer_true_color: '#1192ee', Layer_color_book: '#fcc187', color_125_33_79: '#7d214f',
    };
    expect(colors(doc, Object.keys(want))).toEqual(Object.fromEntries(Object.entries(want).map(([k, v]) => [k, v.toLowerCase()])));
    const layer = (n: string) => doc.layers.find(l => l.name === n)!;
    expect(layer('Layer_Off').visible).toBe(false);
    expect(layer('Layer_Freeze').frozen).toBe(true);
    expect(layer('Layer_color_80').colorAci).toBe(80);
  });

  // True colors become the nearest index in DWG R2000 (the save says so). Indexed layers must keep their exact color.
  it.each(['r2004-ac1018-example.dwg', 'r2018-ac1032-sample.dwg'])('keeps indexed layer colors through save as DWG and reopen (%s)', async name => {
    const doc = await open(name);
    const back = (await parseDwg(serializeDrawingDwg(doc).bytes, name)).doc;
    const own = doc.layers.filter(l => l.colorAci !== undefined && l.colorAci >= 1 && l.colorAci <= 255).map(l => l.name);
    expect(own.length).toBeGreaterThan(4);
    expect(colors(back, own)).toEqual(colors(doc, own));
    expect(back.layers.find(l => l.name === (name.startsWith('r2004') ? 'Tavolo 3' : 'Layer_color_80'))?.colorAci)
      .toBe(name.startsWith('r2004') ? 4 : 80);
  });
});
