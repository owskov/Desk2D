import { describe, expect, it } from 'vitest';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { entityBBox, computeDimensionGeometry } from '../core/entityOps';
import { dimensionTextHeight } from '../core/dimensionDisplay';
import { PAPER_SIZES_MM, type CadDocument, type LayoutConfig } from '../core/types';
import { paperUnitMm } from './paperUnits';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { getLibreDwg, parseDwg } from '../dwg/reader';
import { writeDwgR2000 } from '../dwg/r2000Writer';

/**
 * ark-tommer-forkert-01: a sheet whose Page Setup is in inches (LAYOUT 72=0) keeps its paper-space objects in
 * inches. They are converted to millimetres together with the viewports and the sheet keeps its real size, so the
 * frame, title block and text are not 25.4 times too small, and saving writes a consistent sheet. Sheets already in
 * millimetres, and inch Page Setups whose scale says the objects are in millimetres (1 in = 25.4 units), stay as they
 * are. Facit: AutoCAD LT 2027 console (sheet size, viewport and frame of the same drawings).
 */

const j = (a: (string | number)[]) => a.join('\r\n') + '\r\n';
interface SheetSpec { name: string; w: number; h: number; units72: number; insunits: number; ents: number; s142?: number; s143?: number; extras?: boolean }
/** w/h in inches; `ents` = paper units per inch of the paper-space objects (1 = inches, 25.4 = millimetres). */
function sheetDxf({ name, w, h, units72, insunits, ents, s142 = 1, s143 = 1, extras = false }: SheetSpec): string {
  const u = ents;
  const W = w * u;
  const H = h * u;
  const m = 0.5 * u;
  const tb = [W - 6 * u, m, W - m, m + 1.5 * u];
  const extra = extras
    ? [
        0, 'INSERT', 8, '0', 67, 1, 66, 1, 2, 'TB', 10, 12 * u, 20, 2.5 * u, 41, u, 42, u,
        0, 'ATTRIB', 8, '0', 67, 1, 10, 12.1 * u, 20, 2.7 * u, 40, 0.125 * u, 1, 'A-101', 2, 'DWGNO', 70, 0,
        0, 'SEQEND', 8, '0',
        0, 'HATCH', 8, '0', 67, 1, 10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'ANSI31', 70, 0, 71, 0, 91, 1, 92, 1, 93, 4,
        72, 1, 10, 1 * u, 20, 9 * u, 11, 2 * u, 21, 9 * u, 72, 1, 10, 2 * u, 20, 9 * u, 11, 2 * u, 21, 10 * u,
        72, 1, 10, 2 * u, 20, 10 * u, 11, 1 * u, 21, 10 * u, 72, 1, 10, 1 * u, 20, 10 * u, 11, 1 * u, 21, 9 * u,
        97, 0, 75, 0, 76, 1, 52, 0, 41, 1, 77, 0, 78, 0, 98, 0,
        0, 'DIMENSION', 8, '0', 67, 1, 2, '', 3, 'Standard', 10, 16.5 * u, 20, 10.8 * u, 11, 8.5 * u, 21, 10.9 * u, 70, 1, 1, '',
        100, 'AcDbAlignedDimension', 13, 0.5 * u, 23, 10.5 * u, 14, 16.5 * u, 24, 10.5 * u,
      ]
    : [];
  const blocks = extras
    ? [0, 'BLOCK', 8, '0', 2, 'TB', 70, 2, 10, 0, 20, 0, 30, 0, 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 4, 21, 0,
        0, 'ATTDEF', 8, '0', 10, 0.1, 20, 0.2, 40, 0.125, 1, '', 3, 'DWG NO', 2, 'DWGNO', 70, 0, 0, 'ENDBLK']
    : [];
  return j([
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, insunits, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 70, 2,
    0, 'BLOCK_RECORD', 5, '1F', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space',
    0, 'BLOCK_RECORD', 5, '1B', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space',
    0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'BLOCKS', ...blocks,
    0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
    0, 'LWPOLYLINE', 8, '0', 67, 1, 90, 4, 70, 1, 10, m, 20, m, 10, W - m, 20, m, 10, W - m, 20, H - m, 10, m, 20, H - m,
    0, 'LWPOLYLINE', 8, '0', 67, 1, 90, 4, 70, 1, 10, tb[0], 20, tb[1], 10, tb[2], 20, tb[1], 10, tb[2], 20, tb[3], 10, tb[0], 20, tb[3],
    0, 'TEXT', 8, '0', 67, 1, 10, tb[0] + 0.2 * u, 20, tb[1] + 0.5 * u, 40, 0.25 * u, 1, 'TITLE ' + name,
    ...extra,
    0, 'VIEWPORT', 8, '0', 67, 1, 10, W / 2, 20, (H + 1.5 * u) / 2, 40, W - 2 * u, 41, H - 4 * u, 68, 1, 69, 2, 12, 50, 22, 25, 45, 75, 90, 0,
    0, 'ENDBLK',
    0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 100, 21, 0,
    0, 'CIRCLE', 8, '0', 10, 50, 20, 25, 40, 10,
    0, 'ENDSEC',
    0, 'SECTION', 2, 'OBJECTS',
    0, 'LAYOUT', 5, 'A1', 100, 'AcDbPlotSettings', 1, '', 44, w * 25.4, 45, h * 25.4, 72, units72, 73, 0, 142, s142, 143, s143,
    100, 'AcDbLayout', 1, name, 70, 1, 71, 1, 10, 0, 20, 0, 11, W, 21, H, 330, '1B',
    0, 'ENDSEC', 0, 'EOF',
  ]);
}

const r2 = (v: number) => Math.round(v * 100) / 100;
function bbox(doc: CadDocument, l: LayoutConfig, type?: string): number[] {
  let a = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of l.paperEntities ?? []) {
    if (type && e.type !== type) continue;
    const b = entityBBox(e, doc, 0, true);
    if (!b) continue;
    a = [Math.min(a[0], b.minX), Math.min(a[1], b.minY), Math.max(a[2], b.maxX), Math.max(a[3], b.maxY)];
  }
  return a.map(r2);
}
const frame = (doc: CadDocument, l: LayoutConfig) => {
  // The outer frame is the first polyline.
  const pl = (l.paperEntities ?? []).find((e) => e.type === 'polyline');
  const b = pl && entityBBox(pl, doc, 0, true);
  return b ? [b.minX, b.minY, b.maxX, b.maxY].map(r2) : null;
};
const textH = (l: LayoutConfig) => (l.paperEntities ?? []).filter((e) => e.type === 'text').map((e) => r2((e as { height: number }).height));
const vps = (l: LayoutConfig) => (l.viewports ?? []).map((v) => [v.x, v.y, v.width, v.height].map(r2));
const sheetMm = (l: LayoutConfig) => {
  const s = PAPER_SIZES_MM[l.paperSize];
  return l.orientation === 'landscape' ? [Math.max(s.width, s.height), Math.min(s.width, s.height)] : [s.width, s.height];
};
const model = (doc: CadDocument) => JSON.stringify(doc.entities.map((e) => entityBBox(e, doc, 0, true)));
const reopen = (doc: CadDocument) => parseDxf(writeDxf(doc), 'saved.dxf');
const layoutGroups = (text: string) => {
  const lines = text.split(/\r?\n/);
  const out: Record<string, string>[] = [];
  let cur: Record<string, string> | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = lines[i].trim();
    const v = lines[i + 1].trim();
    if (c === '0') {
      cur = v === 'LAYOUT' ? {} : null;
      if (cur) out.push(cur);
    } else if (cur && !(c in cur)) cur[c] = v;
  }
  return out.filter((l) => l['1'] !== 'Model');
};

describe('paper space with inch Page Setup (ark-tommer-forkert-01)', () => {
  const cases = [
    { file: 'ANSI A', spec: { name: 'ANSI A', w: 11, h: 8.5, units72: 0, insunits: 1, ents: 1 }, paper: 'Letter', sheet: [279.4, 215.9], frame: [12.7, 12.7, 266.7, 203.2], vp: [25.4, 69.85, 228.6, 114.3] },
    { file: 'ANSI B', spec: { name: 'ANSI B', w: 17, h: 11, units72: 0, insunits: 1, ents: 1 }, paper: 'ANSI B', sheet: [431.8, 279.4], frame: [12.7, 12.7, 419.1, 266.7], vp: [25.4, 69.85, 381, 177.8] },
    { file: 'ANSI D', spec: { name: 'ANSI D', w: 34, h: 22, units72: 0, insunits: 1, ents: 1 }, paper: 'ANSI D', sheet: [863.6, 558.8], frame: [12.7, 12.7, 850.9, 546.1], vp: [25.4, 69.85, 812.8, 457.2] },
    { file: 'ANSI B, mm drawing', spec: { name: 'B mm drawing', w: 17, h: 11, units72: 0, insunits: 4, ents: 1 }, paper: 'ANSI B', sheet: [431.8, 279.4], frame: [12.7, 12.7, 419.1, 266.7], vp: [25.4, 69.85, 381, 177.8] },
    { file: 'mixed: inch Page Setup, 1 in = 25.4 units', spec: { name: 'B mixed', w: 17, h: 11, units72: 0, insunits: 4, ents: 25.4, s142: 1, s143: 25.4 }, paper: 'ANSI B', sheet: [431.8, 279.4], frame: [12.7, 12.7, 419.1, 266.7], vp: [25.4, 69.85, 381, 177.8] },
    { file: 'reverse: mm Page Setup, 25.4 mm = 1 unit', spec: { name: 'B reverse', w: 17, h: 11, units72: 1, insunits: 1, ents: 1, s142: 25.4, s143: 1 }, paper: 'ANSI B', sheet: [431.8, 279.4], frame: [12.7, 12.7, 419.1, 266.7], vp: [25.4, 69.85, 381, 177.8] },
    { file: 'A3 in mm', spec: { name: 'A3', w: 420 / 25.4, h: 297 / 25.4, units72: 1, insunits: 4, ents: 25.4 }, paper: 'A3', sheet: [420, 297], frame: [12.7, 12.7, 407.3, 284.3], vp: [25.4, 69.85, 369.2, 195.4] },
  ];
  for (const c of cases) {
    it(`${c.file}: sheet, frame, text and viewport in mm, and the same after saving twice`, () => {
      const doc = parseDxf(sheetDxf(c.spec), 'sheet.dxf');
      const before = model(doc);
      for (const d of [doc, reopen(doc), reopen(reopen(doc))]) {
        const l = d.layouts[0];
        expect(l.paperSize).toBe(c.paper);
        expect(sheetMm(l)).toEqual(c.sheet);
        expect(frame(d, l)).toEqual(c.frame);
        expect(textH(l)).toEqual([6.35]);
        expect(vps(l)).toEqual([c.vp]);
        expect(model(d)).toBe(before);
      }
      const saved = layoutGroups(writeDxf(doc))[0];
      expect([Number(saved['44']), Number(saved['45']), saved['72']]).toEqual([...c.sheet, '1']);
    });
  }

  it('converts blocks, attributes, hatches and dimensions on an inch sheet and keeps what the dimension says', () => {
    const inch = parseDxf(sheetDxf({ name: 'ANSI B', w: 17, h: 11, units72: 0, insunits: 1, ents: 1, extras: true }), 'b.dxf');
    const mm = parseDxf(sheetDxf({ name: 'ANSI B', w: 17, h: 11, units72: 1, insunits: 4, ents: 25.4, extras: true }), 'b-mm.dxf');
    const [li, lm] = [inch.layouts[0], mm.layouts[0]];
    for (const t of ['insert', 'hatch']) expect(bbox(inch, li, t)).toEqual(bbox(mm, lm, t));
    const pts = (l: LayoutConfig) => {
      const d = l.paperEntities!.find((e) => e.type === 'dimension') as { p1: { x: number; y: number }; p2: { x: number; y: number }; textPos: { x: number; y: number } };
      return [d.p1, d.p2, d.textPos].flatMap((p) => [r2(p.x), r2(p.y)]);
    };
    expect(pts(li)).toEqual(pts(lm));
    const ins = li.paperEntities!.find((e) => e.type === 'insert') as { scaleX: number; scaleY: number; attributeOverrides?: Record<string, { height?: number }> };
    expect([r2(ins.scaleX), r2(ins.scaleY)]).toEqual([25.4, 25.4]);
    // The block definition itself is unchanged (it may also be used in model space).
    expect(Object.values(inch.blocks).find((b) => b.name === 'TB')!.entities.map((e) => entityBBox(e, inch, 0, true))).toEqual(
      Object.values(mm.blocks).find((b) => b.name === 'TB')!.entities.map((e) => entityBBox(e, mm, 0, true)));
    const hatch = li.paperEntities!.find((e) => e.type === 'hatch') as { scale: number };
    expect(r2(hatch.scale)).toBe(25.4);
    const dim = li.paperEntities!.find((e) => e.type === 'dimension') as never;
    // The frame is 16 in wide: the dimension still says 16, and its lettering is as large on paper as before.
    expect(computeDimensionGeometry(dim, inch).label).toMatch(/^16([.,]0+)?$/);
    const ds = inch.dimStyles?.find((s) => s.name === 'Standard') ?? inch.dimStyle;
    expect(r2(dimensionTextHeight(dim, inch))).toBe(r2(25.4 * ds.textHeight * (ds.scale || 1)));
    // Saving and reopening keeps all of it.
    const again = reopen(inch).layouts[0];
    for (const t of ['insert', 'hatch', 'dimension']) expect(bbox(inch, again, t)).toEqual(bbox(inch, li, t));
  });

  it('reads the factor from Page Setup units and plot scale, checked against the sheet size', () => {
    const b = { paperW: 431.8, paperH: 279.4 };
    expect(paperUnitMm({ ...b, plotPaperUnits: 0, limW: 17, limH: 11 })).toBe(25.4);
    expect(paperUnitMm({ ...b, plotPaperUnits: 1, limW: 431.8, limH: 279.4 })).toBe(1);
    expect(paperUnitMm({ ...b, plotPaperUnits: 0, scaleNum: 1, scaleDen: 25.4, limW: 431.8, limH: 279.4 })).toBe(1);
    expect(paperUnitMm({ ...b, plotPaperUnits: 1, scaleNum: 25.4, scaleDen: 1, limW: 17, limH: 11 })).toBe(25.4);
    // Limits that clearly say inches overrule a Page Setup that says mm, and the other way round.
    expect(paperUnitMm({ ...b, plotPaperUnits: 1, limW: 17, limH: 11 })).toBe(25.4);
    expect(paperUnitMm({ ...b, plotPaperUnits: 0, limW: 431.8, limH: 279.4 })).toBe(1);
    // AutoCAD limits are the printable area: a margin of a few percent still counts as the sheet.
    expect(paperUnitMm({ ...b, plotPaperUnits: 0, limW: 17.0, limH: 11.0 - 0.67 })).toBe(25.4);
    // Nothing to check against (default 12 x 9 limits, or no paper size): the Page Setup decides.
    expect(paperUnitMm({ ...b, plotPaperUnits: 0, limW: 12, limH: 9 })).toBe(25.4);
    expect(paperUnitMm({ paperW: 0, paperH: 0, plotPaperUnits: 0, limW: 12, limH: 9 })).toBe(25.4);
    expect(paperUnitMm({ paperW: 0, paperH: 0, limW: 12, limH: 9 })).toBe(1);
  });
});

describe('inch sheets made in AutoCAD LT 2027 (test-lab/fixtures/inch-sheets)', () => {
  const fsName = 'node:fs';
  const read = async (name: string) => {
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string, e: string) => string };
    return fs.readFileSync('test-lab/fixtures/inch-sheets/' + name, 'latin1');
  };
  for (const [file, frameMm] of [['ansi-b-in.dxf', [12.7, 12.7, 419.1, 266.7]], ['ansi-b-mixed.dxf', [12.7, 12.7, 419.1, 266.7]]] as const) {
    it(`${file}: ANSI B sheet, frame and viewport in mm`, async () => {
      const doc = parseDxf(await read(file), file);
      for (const d of [doc, reopen(doc)]) {
        const l = d.layouts[0];
        expect([l.paperSize, l.orientation]).toEqual(['ANSI B', 'landscape']);
        expect(frame(d, l)).toEqual(frameMm);
        expect(textH(l)).toEqual([6.35]);
        expect(vps(l)).toEqual([[25.4, 50.8, 381, 203.2]]);
      }
    });
  }

  it('the PDF of the inch sheet is 17 x 11 in with the frame 16 in wide', async () => {
    const doc = parseDxf(await read('ansi-b-in.dxf'), 'ansi-b-in.dxf');
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc, [doc.layouts[0].id]));
    expect(pdf).toContain('MediaBox [0 0 1224 792]');
    expect(pdf).toContain('36 36 m 1188 36 l 1188 756 l 36 756 l 36 36 l h S');
  });
});

describe('saving an inch sheet as DWG (ark-tommer-forkert-01)', () => {
  it('writes the sheet in mm with its own size, and opening it again gives the same sheet', async () => {
    const doc = parseDxf(sheetDxf({ name: 'ANSI B', w: 17, h: 11, units72: 0, insunits: 1, ents: 1 }), 'b.dxf');
    const bytes = writeDwgR2000(doc);
    const libredwg = await getLibreDwg();
    const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    const { database } = libredwg.convertEx(ptr!);
    libredwg.dwg_free(ptr!);
    const sheet = (database.objects.LAYOUT as unknown as Array<{ layoutName: string; maxLimit: { x: number; y: number } }>).find((l) => l.layoutName === 'ANSI B')!;
    // The limits are in paper units: mm, like the objects on the sheet (was 17 x 11 "inches" around mm objects).
    expect([r2(sheet.maxLimit.x), r2(sheet.maxLimit.y)]).toEqual([431.8, 279.4]);
    const back = (await parseDwg(bytes, 'b.dwg')).doc.layouts[0];
    expect([back.paperSize, back.orientation]).toEqual(['ANSI B', 'landscape']);
    expect(frame(doc, back)).toEqual([12.7, 12.7, 419.1, 266.7]);
  }, 30000);
});

describe('a DWG that an older Desk2D wrote for an inch drawing', () => {
  it('opens with its sheet unchanged (it kept the sheet in mm under inch paper units)', async () => {
    const fsName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
    const bytes = new Uint8Array(fs.readFileSync('test-lab/fixtures/inch-sheets/desk2d-older-inch-drawing.dwg'));
    const doc = (await parseDwg(bytes, 'older.dwg')).doc;
    const l = doc.layouts[0];
    expect([l.paperSize, l.orientation]).toEqual(['ANSI B', 'landscape']);
    expect(frame(doc, l)).toEqual([12.7, 12.7, 419.1, 266.7]);
    expect(textH(l)).toEqual([6.35]);
  }, 30000);
});
