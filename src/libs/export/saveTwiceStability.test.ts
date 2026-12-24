import { describe, expect, it } from 'vitest';
import type { CadDocument, DimensionEntity, TextEntity } from '@core/index';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';

/**
 * Open → save → open → save must give the same drawing both times. Each case below changed on the second save.
 */

const enc = new TextEncoder();
type Pair = [number, string | number];
const dxf = (...sections: Pair[][]) =>
  [...sections.flat(), [0, 'EOF'] as Pair].map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const header: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1027'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']];
const openDxf = (text: string, name = 'stable.dxf') => parseDxfBytesWithStats(enc.encode(text), name).doc;
const viaDxf = (doc: CadDocument) => openDxf(writeDxf(doc));
const viaDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'stable.dwg')).doc;

const round = (n: number) => Number(n.toFixed(6));
const dims = (doc: CadDocument) =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension')
    .map(d => ({ kind: d.dimType, p1: [round(d.p1.x), round(d.p1.y)], p2: [round(d.p2.x), round(d.p2.y)] }));

describe('saving twice changes nothing', () => {
  it('a diameter dimension with its text at the centre keeps its rim point (DXF)', async () => {
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string) => Uint8Array };
    const bytes = new Uint8Array(fs.readFileSync('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf'));
    const opened = parseDxfBytesWithStats(bytes, 'r12-ac1009-sample.dxf').doc;
    expect(dims(opened).some(d => d.kind === 'diameter')).toBe(true);
    const once = viaDxf(opened);
    expect(dims(viaDxf(once))).toEqual(dims(once));
  }, 60000);

  it('a diameter dimension with its text at the centre keeps its rim point (synthetic DXF and DWG)', async () => {
    const opened = openDxf(dxf(header, [[0, 'SECTION'], [2, 'ENTITIES'],
      // DIMENSION type 3 (diameter): 10 = far rim point, 11 = text at the centre, 15 = near rim point.
      [0, 'DIMENSION'], [8, '0'], [2, '*D1'], [10, -10], [20, 0], [30, 0], [11, 0], [21, 0], [31, 0], [70, 3],
      [1, ''], [3, 'Standard'], [15, 10], [25, 0], [35, 0], [40, 0],
      [0, 'ENDSEC']]));
    const d0 = dims(opened);
    expect(d0).toHaveLength(1);
    const dxf1 = viaDxf(opened);
    expect(dims(viaDxf(dxf1))).toEqual(dims(dxf1));
    const dwg1 = await viaDwg(opened);
    expect(dims(await viaDwg(dwg1))).toEqual(dims(dwg1));
  }, 60000);

  it('the arc symbol ⌒ in a text stays in DWG', async () => {
    const opened = openDxf(dxf(header, [[0, 'SECTION'], [2, 'ENTITIES'],
      [0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [30, 0], [40, 2.5], [1, '⌒ 12.5'],
      [0, 'ENDSEC']]));
    const text = (d: CadDocument) => d.entities.filter((e): e is TextEntity => e.type === 'text').map(t => t.text);
    expect(text(opened)).toEqual(['⌒ 12.5']);
    const once = await viaDwg(opened);
    expect(text(once)).toEqual(['⌒ 12.5']);
    expect(text(await viaDwg(once))).toEqual(['⌒ 12.5']);
  }, 60000);

  it('the fields of a block keep their order in DWG', async () => {
    const attdef = (tag: string, y: number): Pair[] =>
      [[0, 'ATTDEF'], [8, '0'], [10, 0], [20, y], [30, 0], [40, 2.5], [1, '?'], [3, tag], [2, tag], [70, 0]];
    const opened = openDxf(dxf(header,
      [[0, 'SECTION'], [2, 'BLOCKS'],
        [0, 'BLOCK'], [8, '0'], [2, 'TAGS'], [70, 2], [10, 0], [20, 0], [30, 0], [3, 'TAGS'],
        [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 10], [21, 0], [31, 0],
        ...attdef('A', 0), ...attdef('B', -3), ...attdef('C', -6), ...attdef('D', -9),
        [0, 'ENDBLK'], [8, '0'], [0, 'ENDSEC']],
      [[0, 'SECTION'], [2, 'ENTITIES'], [0, 'INSERT'], [8, '0'], [2, 'TAGS'], [10, 0], [20, 0], [30, 0], [0, 'ENDSEC']]));
    const tags = (d: CadDocument) => d.blocks.TAGS.attDefs?.map(a => a.tag);
    expect(tags(opened)).toEqual(['A', 'B', 'C', 'D']);
    const once = await viaDwg(opened);
    expect(tags(once)).toEqual(['A', 'B', 'C', 'D']);
    expect(tags(await viaDwg(once))).toEqual(['A', 'B', 'C', 'D']);
  }, 60000);
});
