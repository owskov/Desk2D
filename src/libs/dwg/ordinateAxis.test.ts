import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, type CadDocument, type DimensionEntity } from '@core/index';
import { ordinateIsX, parseDwg } from './reader';

/**
 * An X-datum ordinate dimension in a DWG opened as a Y ordinate. libredwg-web reports the DWG
 * "Flags 2" X bit as 128 in `dimensionType` (where 128 also means "text moved"), and the reader only looked for 64.
 * Facit: the AutoCAD-written ordinates in the public corpus (the stored measurement names the axis).
 */
const fsName = 'node:fs';
const read = async (name: string) => {
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync('test-lab/corpus/public/dwg/' + name));
};

function ordinates(doc: CadDocument) {
  const all = [...doc.entities, ...Object.values(doc.blocks).flatMap(b => b.entities), ...doc.layouts.flatMap(l => l.paperEntities ?? [])];
  return all.filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'ordinate')
    .map(o => ({ axis: o.ordinateAxis, label: computeDimensionGeometry(o, doc).label }));
}

describe('DWG ordinate dimensions keep their axis', () => {
  // From R2000 on the example's ISO-25 style holds DIMDSEP 44, so AutoCAD LT 2027 shows 4177,65 (checked in its Core
  // Console). R13 has no DIMDSEP and shows the period.
  const example = (mark: '.' | ',') => [
    { axis: 'y', label: `Y=4177${mark}65` },
    { axis: 'x', label: `X=4630${mark}52` },
    { axis: 'y', label: `Y=4701${mark}85` },
  ];
  it.each([
    ['r13-ac1012-example.dwg', '.'],
    ['r2000-ac1015-example.dwg', ','],
    ['r2004-ac1018-example.dwg', ','],
    ['r2010-ac1024-example.dwg', ','],
    ['r2013-ac1027-example.dwg', ','],
  ] as const)('%s: one X and two Y ordinates', async (name, mark) => {
    const { doc } = await parseDwg(await read(name), name);
    expect(ordinates(doc)).toEqual(example(mark));
  });

  it('r2018-ac1032-sample.dwg: the X ordinate is X', async () => {
    const { doc } = await parseDwg(await read('r2018-ac1032-sample.dwg'), 'r2018-ac1032-sample.dwg');
    expect(ordinates(doc).map(o => o.axis)).toEqual(['y', 'x']);
  });

  it('without the flag, the stored measurement decides, and bit 128 ("text moved") never makes an X ordinate', () => {
    const feature = { x: 30, y: 70 };
    const origin = { x: 0, y: 0 };
    expect(ordinateIsX({ measurement: 30, definitionPoint: origin, dimensionType: 166 }, feature, undefined)).toBe(true);
    expect(ordinateIsX({ measurement: 70, definitionPoint: origin, dimensionType: 166 }, feature, undefined)).toBe(false);
    expect(ordinateIsX({ measurement: 70, definitionPoint: origin, dimensionType: 102 }, feature, 'y')).toBe(false);
    // Ambiguous measurement: only bit 64 counts, not 128.
    expect(ordinateIsX({ dimensionType: 166 }, feature, undefined)).toBe(false);
    expect(ordinateIsX({ dimensionType: 102 }, feature, undefined)).toBe(true);
  });
});
