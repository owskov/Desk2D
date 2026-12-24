import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from './reader';

/**
 * Hidden objects are written to DWG with the entity invisibility flag (DXF 60), as DXF does. Facit checked with
 * AutoCAD LT 2027 Core Console on the same synthetic drawing: AUDIT 0 errors, every hidden object (Model, sheet and
 * block definition) has 60=1, the rest 60=0, showing them again works, and AutoCAD's own DWG and DXF read back the same.
 */
const fsName = 'node:fs';
const read = async (name: string) => {
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync('test-lab/corpus/public/dwg/' + name));
};

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const H = { visible: false } as const;

function hiddenDrawing(): CadDocument {
  const d = createBlankDocument('Hidden', 'mm');
  d.blocks.BLK = { name: 'BLK', basePoint: { x: 0, y: 0 }, entities: [
    { ...base, id: 'b1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
    { ...base, ...H, id: 'b2', type: 'circle', center: { x: 5, y: 5 }, radius: 3 },
  ] } as CadDocument['blocks'][string];
  d.entities.push(...([
    { ...base, id: 'v1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, ...H, id: 'h1', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } },
    { ...base, ...H, id: 'h2', type: 'circle', center: { x: 50, y: 50 }, radius: 7 },
    { ...base, ...H, id: 'h3', type: 'text', position: { x: 0, y: 30 }, height: 2.5, text: 'HIDDEN', rotation: 0, align: 'left' },
    { ...base, ...H, id: 'h4', type: 'insert', blockName: 'BLK', position: { x: 120, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base, id: 'v2', type: 'insert', blockName: 'BLK', position: { x: 150, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base, ...H, id: 'h5', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: -20 }, p2: { x: 50, y: -20 }, textPos: { x: 25, y: -30 } },
    { ...base, ...H, id: 'h7', type: 'polyline', closed: false, vertices: [{ x: 0, y: 60 }, { x: 20, y: 70 }, { x: 40, y: 60 }] },
  ] as CadEntity[]));
  d.layouts[0].paperEntities = [
    { ...base, id: 'pv', type: 'line', p1: { x: 10, y: 10 }, p2: { x: 50, y: 10 } },
    { ...base, ...H, id: 'ph', type: 'line', p1: { x: 10, y: 20 }, p2: { x: 50, y: 20 } },
  ] as CadEntity[];
  return d;
}

const facit = (es: readonly CadEntity[] | undefined) => (es ?? []).map(e => e.type + (e.visible === false ? ':hidden' : ''));
const summary = (d: CadDocument) => ({
  model: facit(d.entities),
  block: facit(d.blocks.BLK?.entities),
  sheet: facit(d.layouts[0].paperEntities),
});
const EXPECTED = {
  model: ['line', 'line:hidden', 'circle:hidden', 'text:hidden', 'insert:hidden', 'insert', 'dimension:hidden', 'polyline:hidden'],
  block: ['line', 'circle:hidden'],
  sheet: ['line', 'line:hidden'],
};

const dwgRound = async (d: CadDocument) => {
  const { bytes, notices } = serializeDrawingDwg(d);
  return { doc: (await parseDwg(bytes, d.name + '.dwg')).doc, notices };
};

describe('hidden objects in DWG', () => {
  it('stays in the file, hidden, in Model, on sheets and in block definitions', async () => {
    const { doc, notices } = await dwgRound(hiddenDrawing());
    expect(notices.join(' ')).not.toMatch(/hidden/i);
    expect(summary(doc)).toEqual(EXPECTED);
  });

  it('survives saving and opening again twice in DWG and in DXF', async () => {
    let dwg = hiddenDrawing();
    let dxf = hiddenDrawing();
    for (let pass = 0; pass < 2; pass++) {
      dwg = (await dwgRound(dwg)).doc;
      expect(summary(dwg), 'DWG pass ' + (pass + 1)).toEqual(EXPECTED);
      dxf = parseDxf(writeDxf(dxf), 'Hidden');
      expect(summary(dxf), 'DXF pass ' + (pass + 1)).toEqual(EXPECTED);
    }
  });

  it('saves the public r2004 sample with its hidden line kept hidden', async () => {
    const opened = (await parseDwg(await read('r2004-ac1018-example.dwg'), 'r2004-ac1018-example.dwg')).doc;
    const hidden = (d: CadDocument) => d.entities.filter(e => e.visible === false)
      .map(e => e.type === 'line' ? [e.type, e.p1.x, e.p1.y, e.p2.x, e.p2.y].map(v => typeof v === 'number' ? +v.toFixed(6) : v) : [e.type]);
    expect(hidden(opened).map(h => h[0])).toEqual(['line']);
    const again = (await dwgRound(opened)).doc;
    expect(hidden(again)).toEqual(hidden(opened));
  });
});
