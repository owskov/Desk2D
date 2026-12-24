import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { getLibreDwg, parseDwg } from './reader';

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

  it('keeps the construction line of the public r2004 sample long enough to cross the drawing', async () => {
    // User Test R1 B2: the sample is drawn in large units; a fixed 10000-unit line was one pixel at Zoom Extents.
    const opened = (await parseDwg(await read('r2004-ac1018-example.dwg'), 'r2004-ac1018-example.dwg')).doc;
    const xl = opened.entities.find(e => e.type === 'xline');
    expect(xl?.layer).toBe('Tavolo 2');
    const again = (await dwgRound(opened)).doc;
    const line = again.entities.find(e => e.type === 'line' && e.layer === 'Tavolo 2');
    expect(line?.type).toBe('line');
    if (line?.type !== 'line' || xl?.type !== 'xline') return;
    const xs = opened.entities.flatMap(e => e.type === 'line' ? [e.p1.x, e.p2.x] : e.type === 'polyline' ? e.vertices.map(v => v.x) : []);
    const width = Math.max(...xs) - Math.min(...xs);
    expect(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeGreaterThan(2 * width);
    // Still the same line: through the origin, in the same direction.
    const cross = (line.p2.x - line.p1.x) * (xl.origin.y - line.p1.y) - (line.p2.y - line.p1.y) * (xl.origin.x - line.p1.x);
    expect(Math.abs(cross) / Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeLessThan(1e-3);
  });
});

describe('hidden objects next to the title block in DWG', () => {
  /** Desk2D title-block INSERTs in paper space, read the way other programs read the file. */
  async function titleBlocksInFile(bytes: Uint8Array) {
    const ld = await getLibreDwg();
    const ptr = ld.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    const { database } = ld.convertEx(ptr!);
    ld.dwg_free(ptr!);
    const recs = database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string; handle: number | string }>;
    const paper = new Set(recs.filter(r => /^\*Paper_Space/i.test(r.name)).map(r => String(r.handle)));
    return (database.entities as unknown as Array<{ type: string; name?: string; ownerBlockRecordSoftId?: number | string }>)
      .filter(e => e.type === 'INSERT' && /^DESK2D_TITLEBLOCK/.test(e.name ?? '') && paper.has(String(e.ownerBlockRecordSoftId))).length;
  }

  it('a filled-in title block and a hidden object on the sheet, saved as DWG twice: one title block, the object still hidden', async () => {
    const d = createBlankDocument('Titel', 'mm');
    Object.assign(d.layouts[0], { title: 'Lagerhal 3 æøå', drawingNumber: 'TG-4711', revision: 'B', author: 'Søren', showTitleBlock: true });
    d.layouts[0].paperEntities = [
      { ...base, id: 'pv', type: 'line', p1: { x: 20, y: 150 }, p2: { x: 120, y: 150 } },
      { ...base, ...H, id: 'ph', type: 'circle', center: { x: 60, y: 120 }, radius: 8 },
    ] as CadEntity[];
    let doc: CadDocument = d;
    for (const round of [1, 2]) {
      const bytes = serializeDrawingDwg(doc).bytes;
      expect(await titleBlocksInFile(bytes), `round ${round}: title blocks in the file`).toBe(1);
      doc = (await parseDwg(bytes, 'Titel.dwg')).doc;
      const sheet = doc.layouts[0];
      expect(sheet.showTitleBlock).toBe(true);
      expect([sheet.title, sheet.drawingNumber, sheet.revision, sheet.author]).toEqual(['Lagerhal 3 æøå', 'TG-4711', 'B', 'Søren']);
      // Desk2D's title block comes back as the sheet's own fields, not as a copy on the paper.
      const paper = sheet.paperEntities ?? [];
      expect(paper.map(e => [e.type, e.visible !== false])).toEqual([['line', true], ['circle', false]]);
      expect(Object.keys(doc.blocks).filter(n => /DESK2D_TITLEBLOCK/i.test(n))).toEqual([]);
    }
  }, 30000);
});
