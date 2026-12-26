import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, loadAppLanguage, makeBaseProps, type CadDocument, type CadEntity, type InsertEntity, type LayoutConfig } from '@core/index';
import { applyOwnTitleBlockDefault, resolveSheetTitle, sheetHasOwnTitleArea, typedSheetTitle } from '@core/paperSheet';
import { isUserSheetTitle, restoreFileTitleBlocks, titleFieldIssues, withFileTitleBlocks } from '@core/titleBlockFile';
import { parseDwg } from '@dwg/index';
import { refreshDocumentFields } from '../scripting/fieldsAndFormulas';
import { getLibreDwg } from '@dwg/reader';
import { inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { serializeDrawingDwg } from './drawingDwg';
import { saveDetail } from './saveNotice';
import { verifyDrawingSave } from './verifyDrawingSave';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';

const LONG = ('Ombygning af kælder og 1. sal, æøå ÆØÅ, 中文图纸说明 — ').repeat(6).slice(0, 300);
type Fields = Pick<LayoutConfig, 'title' | 'drawingNumber' | 'revision' | 'author' | 'showTitleBlock'>;
const SHEET1: Fields = { title: 'Plan æøå ÆØÅ 中文图纸', drawingNumber: 'TG-中-01', revision: 'Å', author: 'Søren 李', showTitleBlock: true };
const SHEET2: Fields = { title: LONG, drawingNumber: 'D-0002/ø', revision: 'B2', author: 'Ann-Kathrin Æbelø', showTitleBlock: true };

function drawing(): CadDocument {
  const doc = createBlankDocument('Tegning1', 'mm');
  Object.assign(doc.layouts[0], SHEET1);
  Object.assign(doc.layouts[1], SHEET2);
  doc.entities.push({ ...makeBaseProps(doc), id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 500 } });
  return doc;
}

/** A sheet from another program: its own title block (frame and text) at the bottom of the paper. */
function foreignSheet(doc: CadDocument): CadEntity[] {
  const b = { ...makeBaseProps(doc), layer: '0' };
  return [
    { ...b, id: 'f1', type: 'polyline', closed: true, vertices: [{ x: 230, y: 10 }, { x: 410, y: 10 }, { x: 410, y: 50 }, { x: 230, y: 50 }] },
    { ...b, id: 'f2', type: 'text', position: { x: 235, y: 30 }, text: 'CARIMBO · Projeto 77', height: 4, rotation: 0, align: 'left' },
  ] as CadEntity[];
}

/** Desk2D's 10 mm page frame on an A3 landscape sheet (the title block's own box is lower). */
const A3_FRAME = /28\.346 28\.346 1133\.858 785\.197 re S/g;

/** Sheet 1 as another program leaves it after exploding Desk2D's title block: loose lines and texts, no block. */
function explodedTitleBlock(doc: CadDocument): CadDocument {
  const file = withFileTitleBlocks(doc);
  const insert = file.layouts[0].paperEntities?.find((e) => e.type === 'insert') as InsertEntity;
  const block = file.blocks[insert.blockName];
  const values = (block.attDefs ?? []).map((a, i) => ({
    ...makeBaseProps(doc), id: `x-attr-${i}`, type: 'text', position: a.position, text: insert.attributes?.[a.tag] ?? '', height: a.height, rotation: 0, align: 'left',
  }) as CadEntity);
  doc.layouts[0].paperEntities = [...block.entities.map((e, i) => ({ ...e, id: `x-${i}` })), ...values];
  return doc;
}

const fields = (l: LayoutConfig): Fields =>
  ({ title: l.title, drawingNumber: l.drawingNumber, revision: l.revision, author: l.author, showTitleBlock: l.showTitleBlock });

async function viaDwg(doc: CadDocument) {
  return (await parseDwg(serializeDrawingDwg(doc).bytes, 'Tegning1.dwg')).doc;
}
const viaDxf = (doc: CadDocument) => parseDxf(writeDxf(doc), 'Tegning1');

/** What another program reads from a DXF: the paper-space INSERTs and their ATTRIB values (no Desk2D comment). */
function dxfPaperInserts(dxf: string) {
  const rows = dxf.split(/\r?\n/);
  const out: Array<{ block: string; attribs: Record<string, string> }> = [];
  let entities = false;
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = rows[i].trim(), value = rows[i + 1];
    if (code === '2' && rows[i - 2]?.trim() === '0' && rows[i - 1] === 'SECTION') entities = value === 'ENTITIES' || value === 'BLOCKS';
    if (!entities || code !== '0' || (value !== 'INSERT' && value !== 'ATTRIB')) continue;
    const rec: Record<string, string> = {};
    for (let k = i + 2; k + 1 < rows.length && rows[k].trim() !== '0'; k += 2) rec[rows[k].trim()] = rec[rows[k].trim()] ?? rows[k + 1];
    if (value === 'INSERT' && rec['67'] === '1') out.push({ block: rec['2'], attribs: {} });
    else if (value === 'ATTRIB' && out.length) out[out.length - 1].attribs[rec['2']] = rec['1'];
  }
  return out;
}
const decodeU = (s: string) => s.replace(/\\U\+([0-9A-F]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

describe.each([
  ['DWG', viaDwg],
  ['DXF', viaDxf],
] as const)('title block fields in %s', (_fmt, save) => {
  it('survive save → reopen twice on two sheets with different fields (æøå, 中文, 300 characters)', async () => {
    const once = await save(drawing());
    expect(once.layouts.map(fields)).toEqual([SHEET1, SHEET2]);
    const twice = await save(once);
    expect(twice.layouts.map(fields)).toEqual([SHEET1, SHEET2]);
    // No copies: nothing new on the sheets and no title-block blocks left in the drawing.
    expect(twice.layouts.map((l) => l.paperEntities?.length ?? 0)).toEqual([0, 0]);
    expect(Object.keys(twice.blocks)).toEqual(Object.keys(drawing().blocks));
  }, 30000);

  it('keep an edited value and a title block switched off', async () => {
    const once = await save(drawing());
    once.layouts[0].revision = 'C';
    once.layouts[1].showTitleBlock = false;
    const again = await save(once);
    expect(again.layouts.map(fields)).toEqual([{ ...SHEET1, revision: 'C' }, { ...SHEET2, showTitleBlock: false }]);
    const third = await save(again);
    expect(third.layouts.map(fields)).toEqual([{ ...SHEET1, revision: 'C' }, { ...SHEET2, showTitleBlock: false }]);
    expect(third.layouts.map((l) => l.paperEntities?.length ?? 0)).toEqual([0, 0]);
  }, 30000);

  it('after reopening, the title block is Desk2D\'s own again: on, editable, and printed once in PDF', async () => {
    const doc = drawing();
    doc.layouts[0].drawingNumber = 'TG-4711';
    const back = await save(await save(doc));
    const sheet = back.layouts[0];
    // Nothing of ours is left on the paper, so a check for "the sheet's own title block" finds none.
    expect(sheet.paperEntities ?? []).toEqual([]);
    expect(sheet.showTitleBlock).toBe(true);
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(back, sheet));
    expect(pdf.match(/\(DWG NO\.\)/g)?.length).toBe(1);
    expect(pdf.match(/TG-4711/g)?.length).toBe(1);
    // Kept on the sheet, the file's title block would print a second time.
    const kept = withFileTitleBlocks(back);
    expect(new TextDecoder('latin1').decode(exportDocumentToPdf(kept, kept.layouts[0])).match(/TG-4711/g)?.length).toBe(2);
  }, 30000);

  it('a reopened file with Desk2D\'s title block: recognised as ours, not as the sheet\'s own; one frame and one title block in PDF', async () => {
    const back = await save(await save(drawing()));
    for (const sheet of back.layouts) {
      expect(sheetHasOwnTitleArea(back, sheet)).toBe(false);
      expect(sheet.showTitleBlock).toBe(true);
    }
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(back, back.layouts[0]));
    expect(pdf.match(A3_FRAME)?.length).toBe(1);
    expect(pdf.match(/\(DRAWING TITLE\)/g)?.length).toBe(1);
  }, 30000);

  it('taken apart in another program: the loose title block is the sheet\'s own, so Desk2D prints neither its title block nor its frame on top', async () => {
    const back = await save(explodedTitleBlock(drawing()));
    const sheet = back.layouts[0];
    expect(sheet.paperEntities?.some((e) => e.type === 'text' && e.text === 'DWG NO.')).toBe(true);
    expect(sheetHasOwnTitleArea(back, sheet)).toBe(true);
    expect(sheet.showTitleBlock).toBe(false);
    // The fields stay in Page Setup; the other sheet is untouched.
    expect(fields(sheet)).toEqual({ ...SHEET1, showTitleBlock: false });
    expect(fields(back.layouts[1])).toEqual(SHEET2);
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(back, sheet));
    expect(pdf.match(/\(DWG NO\.\)/g)?.length).toBe(1);
    expect(pdf.match(A3_FRAME)).toBeNull();
  }, 30000);

  it('keep the fields next to layout viewports and the sheet\'s own objects', async () => {
    const doc = drawing();
    doc.layouts[0].viewports = [{ id: 'vp1', x: 20, y: 40, width: 200, height: 150, camera: { x: 500, y: 250, zoom: 1 }, scale: 10, locked: false, frozenLayers: [] }];
    doc.layouts[0].paperEntities = [{ ...makeBaseProps(doc), id: 'n1', type: 'text', position: { x: 20, y: 250 }, text: 'Note', height: 3.5, rotation: 0, align: 'left' } as CadEntity];
    const back = await save(await save(doc));
    expect(back.layouts.map(fields)).toEqual([SHEET1, SHEET2]);
    expect(back.layouts[0].viewports?.map((v) => [v.x, v.y, v.width, v.height, v.scale])).toEqual([[20, 40, 200, 150, 10]]);
    expect(back.layouts[0].paperEntities?.map((e) => e.type)).toEqual(['text']);
  }, 30000);

  it('never adds Desk2D\'s title block to a sheet with its own title block, and leaves that sheet as it is', async () => {
    const doc = createBlankDocument('Projeto77', 'mm');
    doc.layouts[0].title = doc.name; // as opened from a file: the title is the file name
    doc.layouts[0].paperEntities = foreignSheet(doc);
    const back = await save(doc);
    expect(back.layouts[0].paperEntities?.map((e) => e.type).sort()).toEqual(['polyline', 'text']);
    expect(Object.keys(back.blocks).filter((n) => /DESK2D_TITLEBLOCK/i.test(n))).toEqual([]);
    expect(writeDxf(doc)).not.toMatch(/DESK2D_TITLEBLOCK/);
    // Even with fields filled in, the sheet's own title block is not covered: the fields stay with Desk2D only.
    Object.assign(doc.layouts[0], SHEET1);
    expect(writeDxf(doc)).not.toMatch(/DESK2D_TITLEBLOCK/);
    const filled = await save(doc);
    expect(fields(filled.layouts[0])).toEqual(SHEET1);
    expect(filled.layouts[0].paperEntities?.map((e) => e.type).sort()).toEqual(['polyline', 'text']);
  }, 30000);
});

describe('the sheet\'s print settings in DWG', () => {
  // User Test R1 B1: "Black & white" was gone after reopening a DWG (DXF kept it).
  const PRINT = {
    scale: 50, monochrome: true, plotStyleName: 'monochrome.ctb', includeLayers: true, pdfA: true,
    tiledPrint: true, tileOverlapMm: 15, tileCropMarks: false, tileScale: 2, autoDarkenLightColors: false,
  } as const;
  const print = (l: LayoutConfig) => Object.fromEntries(Object.keys(PRINT).map((k) => [k, l[k as keyof typeof PRINT]]));

  it('survive save → reopen twice, with and without filled-in title fields', async () => {
    const doc = drawing();
    Object.assign(doc.layouts[0], PRINT);
    Object.assign(doc.layouts[1], { title: '', drawingNumber: '', revision: '', author: '', monochrome: true });
    const back = await viaDwg(await viaDwg(doc));
    expect(print(back.layouts[0])).toEqual(PRINT);
    expect(fields(back.layouts[0])).toEqual(SHEET1);
    expect(back.layouts[1].monochrome).toBe(true);
  }, 30000);

  it('the sheets of an untouched drawing keep their own settings (the second one prints in black and white)', async () => {
    const doc = createBlankDocument('Tom', 'mm');
    const back = await viaDwg(doc);
    expect(back.layouts.map(print)).toEqual(doc.layouts.map(print));
  }, 30000);
});

describe('a title nobody typed never puts a title block in the file (open A, save as B, open B, save)', () => {
  // titelblok-dwg-felter-02: the r12 sample got Desk2D's title block on the second save, stamped with the old file name.
  // A customer file from another program: the public r12 sample (one sheet, no Desk2D data).
  let DXF_IN = '';
  beforeAll(async () => {
    const fsModule = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string) => Uint8Array };
    DXF_IN = new TextDecoder('latin1').decode(fs.readFileSync('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf'));
  });
  const titleBlocks = (dxf: string) => dxfPaperInserts(dxf).filter((i) => /DESK2D_TITLEBLOCK/i.test(i.block)).length;
  type Fmt = { ext: string; save: (doc: CadDocument) => Promise<string>; open: (doc: CadDocument, name: string) => Promise<CadDocument> };
  const DXF: Fmt = { ext: 'dxf', save: async (doc) => writeDxf(doc), open: async (doc, name) => parseDxf(writeDxf(doc), name) };
  const DWG: Fmt = {
    ext: 'dwg',
    save: async (doc) => writeDxf((await parseDwg(serializeDrawingDwg(doc).bytes, `${doc.name}.dwg`)).doc),
    open: async (doc, name) => (await parseDwg(serializeDrawingDwg(doc).bytes, `${name}.dwg`)).doc,
  };
  /** A customer file opened as A, saved as B, B opened and saved again (and once more through .f2d and the other format). */
  async function rounds(fmt: Fmt, fill?: (l: LayoutConfig) => void) {
    let doc = parseDxf(DXF_IN, 'Kunde_A');
    if (fill) fill(doc.layouts[0]);
    const out: string[] = [];
    for (const name of ['Kunde_B', 'Kunde_C_rev2', 'Omdoebt']) {
      doc = await fmt.open(doc, name);
      out.push(writeDxf(doc), await fmt.save(doc));
    }
    doc = deserializeProject(serializeProject(doc), 'Fra_f2d');
    out.push(writeDxf(doc), await (fmt === DXF ? DWG : DXF).save(doc));
    return { doc, files: out };
  }

  it.each([['DXF', DXF], ['DWG', DWG]] as const)('%s: an untouched sheet gets no title block and no extra objects', async (_n, fmt) => {
    const { doc, files } = await rounds(fmt);
    expect(files.map(titleBlocks)).toEqual(files.map(() => 0));
    expect(doc.layouts.map((l) => l.paperEntities?.length ?? 0)).toEqual(doc.layouts.map(() => 0));
    expect(Object.keys(doc.blocks).filter((n) => /DESK2D_TITLEBLOCK/i.test(n))).toEqual([]);
  }, 60000);

  it.each([['DXF', DXF], ['DWG', DWG]] as const)('%s: a title the user typed gives exactly one title block every time', async (_n, fmt) => {
    const { doc, files } = await rounds(fmt, (l) => { l.title = 'Lagerhal 3 æøå'; });
    expect(files.map(titleBlocks)).toEqual(files.map(() => 1));
    expect(doc.layouts[0].title).toBe('Lagerhal 3 æøå');
    expect(doc.layouts[0].paperEntities ?? []).toEqual([]);
  }, 60000);

  it('Save As / rename: the title the file name gave the sheet does not become the user\'s, in DXF and DWG', () => {
    const doc = parseDxf(DXF_IN, 'Kunde_A');
    doc.name = 'Kunde_B';
    const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
    expect(writeDxf(doc)).not.toMatch(/DESK2D_TITLEBLOCK/);
    expect(latin1(serializeDrawingDwg(doc).bytes)).not.toMatch(/DESK2D_TITLEBLOCK/);
    expect(titleFieldIssues(doc)).toEqual([]);
    doc.layouts[0].title = 'Kunde_A rev. 2';
    expect(latin1(serializeDrawingDwg(doc).bytes)).toMatch(/DESK2D_TITLEBLOCK/);
  });

  it('a title a dialog filled in by itself stays automatic until the user changes it', () => {
    // The PDF dialog fills in the shown title (here the drawing name) and saves it with the sheet.
    expect(isUserSheetTitle({ title: 'Drawing1', autoTitle: 'Drawing1' }, 'Kunde_B')).toBe(false);
    expect(isUserSheetTitle({ title: 'Drawing1' }, 'Kunde_B')).toBe(true);
    expect(isUserSheetTitle({ title: 'Lagerhal 3', autoTitle: 'Drawing1' }, 'Kunde_B')).toBe(true);
    expect(isUserSheetTitle({ title: 'Kunde_B' }, 'Kunde_B.dxf')).toBe(false);
  });

  it('the r12 sample opened under its own name, saved, and opened under another name: no title block', () => {
    const s1 = writeDxf(parseDxf(DXF_IN, 'r12-ac1009-sample'));
    expect(s1).not.toMatch(/DESK2D_TITLEBLOCK/);
    expect(writeDxf(parseDxf(s1, 'attr'))).not.toMatch(/DESK2D_TITLEBLOCK/);
  });
});

describe('saving to an existing file', () => {
  it('the check after writing finds the same drawing (the title block in the file is not an extra object)', async () => {
    const doc = drawing();
    doc.layouts[0].paperEntities = [{ ...makeBaseProps(doc), id: 'n1', type: 'text', position: { x: 20, y: 250 }, text: 'Note', height: 3.5, rotation: 0, align: 'left' } as CadEntity];
    const dwg = new Blob([serializeDrawingDwg(doc).bytes as unknown as BlobPart]);
    expect(await verifyDrawingSave(doc, dwg, 'Tegning1.dwg')).toBe(true);
    expect(await verifyDrawingSave(doc, new Blob([writeDxf(doc)]), 'Tegning1.dxf')).toBe(true);
  }, 30000);
});

describe('what other programs see', () => {
  it('DXF: one title block with the fields as attributes on each filled-in sheet, in paper space', () => {
    const dxf = writeDxf(drawing());
    const inserts = dxfPaperInserts(dxf).filter((i) => /^DESK2D_TITLEBLOCK/.test(i.block)).sort((a, b) => a.block.localeCompare(b.block));
    expect(inserts.map((i) => i.block)).toEqual(['DESK2D_TITLEBLOCK_1', 'DESK2D_TITLEBLOCK_2']);
    const attrs = inserts.map((i) => Object.fromEntries(Object.entries(i.attribs).map(([k, v]) => [k, decodeU(v)])));
    expect(attrs[0]).toEqual({ TITLE: SHEET1.title, DRAWING_NO: SHEET1.drawingNumber, REVISION: SHEET1.revision, DRAWN_BY: SHEET1.author });
    expect(attrs[1]).toEqual({ TITLE: SHEET2.title, DRAWING_NO: SHEET2.drawingNumber, REVISION: SHEET2.revision, DRAWN_BY: SHEET2.author });
    // The labels are ordinary text in the block, so the sheet reads like a title block without Desk2D.
    expect(dxf).toMatch(/\n1\r?\nDRAWING TITLE\r?\n/);
    expect(dxf).toMatch(/\n1\r?\nDWG NO\.\r?\n/);
    // Colour 7 (black on paper) without a true colour, also when layer 0 has Desk2D's pale screen colour.
    const rows = dxf.split(/\r?\n/);
    const records: Array<Record<string, string>> = [];
    let inBlock = false;
    for (let i = 0; i + 1 < rows.length; i += 2) {
      const code = rows[i].trim(), value = rows[i + 1];
      if (code === '0' && value === 'BLOCK') inBlock = false;
      if (code === '2' && value === 'DESK2D_TITLEBLOCK_1' && records.length === 0 && rows[i - 2]?.trim() === '100' && rows[i - 1] === 'AcDbBlockBegin') inBlock = true;
      if (!inBlock) continue;
      if (code === '0' && value === 'ENDBLK') break;
      if (code === '0') records.push({ type: value });
      else if (records.length) records[records.length - 1][code] = value;
    }
    const drawn = records.filter((r) => r.type === 'LINE' || r.type === 'TEXT');
    expect(drawn.length).toBe(8 + 10);
    for (const r of drawn) {
      expect(r['62']).toBe('7');
      expect(r['420']).toBeUndefined();
    }
  });

  it('a long value stays inside its cell: narrower and, if needed, smaller letters', () => {
    const doc = drawing();
    const blocks = withFileTitleBlocks(doc).blocks;
    const title = (n: string) => blocks[n].attDefs!.find((a) => a.tag === 'TITLE')!;
    expect(title('DESK2D_TITLEBLOCK_1')).toMatchObject({ height: 5 });
    expect(title('DESK2D_TITLEBLOCK_1').widthFactor).toBeUndefined();
    const long = title('DESK2D_TITLEBLOCK_2');
    // A4 landscape: the title cell is 0.48 × 277 mm wide, less 6 mm of padding.
    const room = 0.48 * 277 - 6;
    let em = 0;
    for (const ch of SHEET2.title) em += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.75;
    expect(long.widthFactor).toBe(0.3);
    expect(long.height).toBeGreaterThanOrEqual(1.5);
    expect(em * long.height * long.widthFactor!).toBeLessThanOrEqual(room + 0.01);
  });

  it('DWG: the same title block, read the way other programs read the file', async () => {
    const bytes = serializeDrawingDwg(drawing()).bytes;
    const ld = await getLibreDwg();
    const ptr = ld.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    const { database } = ld.convertEx(ptr!);
    ld.dwg_free(ptr!);
    const recs = database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string; handle: number | string }>;
    const paper = new Set(recs.filter((r) => /^\*Paper_Space/i.test(r.name)).map((r) => String(r.handle)));
    const inserts = (database.entities as unknown as Array<{ type: string; name?: string; ownerBlockRecordSoftId?: number | string; attribs?: Array<{ tag: string; text: { text: string } }> }>)
      .filter((e) => e.type === 'INSERT' && /^DESK2D_TITLEBLOCK/.test(e.name ?? ''));
    expect(inserts.map((e) => e.name)).toEqual(['DESK2D_TITLEBLOCK_1', 'DESK2D_TITLEBLOCK_2']);
    expect(inserts.every((e) => paper.has(String(e.ownerBlockRecordSoftId)))).toBe(true);
    const attrs = inserts.map((e) => Object.fromEntries((e.attribs ?? []).map((a) => [a.tag, a.text.text])));
    expect(attrs[0]).toEqual({ TITLE: SHEET1.title, DRAWING_NO: SHEET1.drawingNumber, REVISION: SHEET1.revision, DRAWN_BY: SHEET1.author });
    expect(attrs[1].TITLE).toBe(SHEET2.title);
  }, 30000);

  it('a value changed in another program comes back, also without Desk2D\'s own data in the file', () => {
    const dxf = writeDxf(drawing()).replace('\nTG-\\U+4E2D-01\n', '\nTG-99\n');
    expect(parseDxf(dxf, 'Tegning1').layouts[0].drawingNumber).toBe('TG-99');
    // Another program that re-saves the DXF drops the Desk2D comment: the attributes still carry the fields.
    const plain = dxf.replace(/^999\r?\nDESK2D_LAYOUTS_B64:.*\r?\n/m, '');
    expect(plain).not.toMatch(/DESK2D_LAYOUTS_B64/);
    const back = parseDxf(plain, 'Tegning1');
    expect(back.layouts.slice(0, 2).map(fields)).toEqual([{ ...SHEET1, drawingNumber: 'TG-99' }, SHEET2]);
    expect(back.layouts.slice(0, 2).map((l) => l.paperEntities?.length ?? 0)).toEqual([0, 0]);
  });

  it('a file read before its title block is recognised: the importer\'s "own title block" default does not stick', () => {
    // The DWG reader turns Desk2D's title block off on sheets with content in the title strip before it looks for
    // ours (and a DWG without Desk2D's data has nothing else to switch it back on).
    const file = withFileTitleBlocks(drawing());
    applyOwnTitleBlockDefault(file, file.layouts);
    expect(file.layouts.map((l) => l.showTitleBlock)).toEqual([false, false]);
    restoreFileTitleBlocks(file);
    expect(file.layouts.map((l) => [l.showTitleBlock, l.paperEntities?.length ?? 0, sheetHasOwnTitleArea(file, l)])).toEqual([[true, 0, false], [true, 0, false]]);
  });

  it('an untouched sheet and a sheet with the title block off get no title block in the file', () => {
    expect(writeDxf(createBlankDocument('Tom', 'mm'))).not.toMatch(/DESK2D_TITLEBLOCK/);
    const off = drawing();
    off.layouts.forEach((l) => { l.showTitleBlock = false; });
    expect(writeDxf(off)).not.toMatch(/DESK2D_TITLEBLOCK/);
  });

  it('writing a file does not change the drawing itself (.f2d, PDF, SVG and print use it unchanged)', () => {
    const doc = drawing();
    const before = JSON.stringify(doc);
    writeDxf(doc);
    serializeDrawingDwg(doc);
    expect(JSON.stringify(doc)).toBe(before);
    const untouched = createBlankDocument('Tom', 'mm');
    expect(withFileTitleBlocks(untouched)).toBe(untouched);
  });
});

describe('what cannot be kept is named before saving', () => {
  function foreignFilled() {
    const doc = createBlankDocument('Projeto77', 'mm');
    doc.layouts[0].paperEntities = foreignSheet(doc);
    Object.assign(doc.layouts[0], { title: 'Casa 7', drawingNumber: 'P-7', revision: '', author: '' });
    return doc;
  }

  it('fields on a sheet with its own title block: named per field, in DWG and DXF and in the user\'s language', async () => {
    await loadAppLanguage('zh');
    const dwg = serializeDrawingDwg(foreignFilled()).notices;
    const note = 'Sheet "Layout 1 (A3)" has its own objects where the title block goes, so Desk2D\'s title block is not added to the file. Desk2D keeps these fields, but other programs do not show them: Title, Drawing no.';
    expect(dwg).toContain(note);
    expect(saveDetail(note, 'da')).toBe('Arket »Layout 1 (A3)« har egne objekter, hvor tegningshovedet skal stå, så Desk2D\'s tegningshoved kommer ikke med i filen. Desk2D beholder disse felter, men andre programmer viser dem ikke: Titel, Tegningsnr.');
    expect(saveDetail(note, 'zh')).toContain('Layout 1 (A3)');
    expect(saveDetail(note, 'zh')).toContain('标题, 图号');
    expect(inspectDxfExport(foreignFilled(), 'da').notes).toContain(saveDetail(note, 'da'));
  });

  it('no note when the fields are kept and shown, or nobody filled them in', () => {
    expect(serializeDrawingDwg(drawing()).notices.filter((n) => /title block/.test(n))).toEqual([]);
    expect(inspectDxfExport(drawing()).notes).toEqual([]);
    const untouched = foreignFilled();
    Object.assign(untouched.layouts[0], { title: untouched.name, drawingNumber: '' });
    expect(serializeDrawingDwg(untouched).notices).toEqual([]);
  });

  it('a field with line breaks: other programs get one line (named), Desk2D keeps the breaks', async () => {
    const doc = drawing();
    doc.layouts[0].title = 'Plan\nstueetage';
    const notices = serializeDrawingDwg(doc).notices;
    expect(notices).toContain('Sheet "Layout 1 (A3)": other programs show these title block fields on one line: Title');
    expect(dxfPaperInserts(writeDxf(doc)).find((i) => i.block === 'DESK2D_TITLEBLOCK_1')?.attribs.TITLE).toBe('Plan stueetage');
    expect((await viaDwg(doc)).layouts[0].title).toBe('Plan\nstueetage');
    expect(viaDxf(doc).layouts[0].title).toBe('Plan\nstueetage');
  }, 30000);

  it('opened DWG/DXF prefers the named sheet to the opened file name (never Imported_DXF or a prior auto-title) on the sheet and PDF suggestion', async () => {
    // Reproduces K4: a DXF parsed without a filename (default "Imported_DXF") whose sheet has a print setting / showTitleBlock=false,
    // saved to DWG or DXF, then opened under a real filename (and saved/reopened under another name).
    const rawDxf = writeDxf(createBlankDocument('Tmp', 'mm')).replace(/^999\r?\nDESK2D_LAYOUTS_B64:.*\r?\n/m, '');
    const imported = parseDxf(rawDxf); // defaults to "Imported_DXF"
    imported.layouts[0].name = 'Plan A3 (1_50)';
    imported.layouts[0].showTitleBlock = false;
    imported.layouts[0].scale = 50;

    // 1) DWG saved from that document and opened as hal-drejet-visningsfelt-no.dwg
    const dwgBytes = serializeDrawingDwg(imported).bytes;
    const openedDwg = (await parseDwg(dwgBytes, 'hal-drejet-visningsfelt-no.dwg')).doc;
    expect(openedDwg.layouts[0].title).toBe('hal-drejet-visningsfelt-no');
    expect(resolveSheetTitle(openedDwg.layouts[0], openedDwg.name)).toBe('Plan A3 (1_50)');

    // Saving again and reopening under a new name updates the automatic title to the new filename.
    const reopenedDwg = (await parseDwg(serializeDrawingDwg(openedDwg).bytes, 'hal-rev2.dwg')).doc;
    expect(reopenedDwg.layouts[0].title).toBe('hal-rev2');
    expect(resolveSheetTitle(reopenedDwg.layouts[0], reopenedDwg.name)).toBe('Plan A3 (1_50)');

    // 2) Same for DXF
    const dxfText = writeDxf(imported);
    const openedDxf = parseDxf(dxfText, 'hal-drejet-visningsfelt-no.dxf');
    expect(openedDxf.layouts[0].title).toBe('hal-drejet-visningsfelt-no');
    expect(resolveSheetTitle(openedDxf.layouts[0], openedDxf.name)).toBe('Plan A3 (1_50)');

    const reopenedDxf = parseDxf(writeDxf(openedDxf), 'hal-rev2.dxf');
    expect(reopenedDxf.layouts[0].title).toBe('hal-rev2');
    expect(resolveSheetTitle(reopenedDxf.layouts[0], reopenedDxf.name)).toBe('Plan A3 (1_50)');

    // 3) A user-typed title still wins over the filename across save & reopen.
    reopenedDwg.layouts[0].title = 'Hovedhal Syd';
    const withUserDwg = (await parseDwg(serializeDrawingDwg(reopenedDwg).bytes, 'hal-rev3.dwg')).doc;
    expect(withUserDwg.layouts[0].title).toBe('Hovedhal Syd');
    expect(resolveSheetTitle(withUserDwg.layouts[0], withUserDwg.name)).toBe('Hovedhal Syd');
    const withUserDxf = parseDxf(writeDxf(reopenedDwg), 'hal-rev3.dxf');
    expect(withUserDxf.layouts[0].title).toBe('Hovedhal Syd');
    expect(resolveSheetTitle(withUserDxf.layouts[0], withUserDxf.name)).toBe('Hovedhal Syd');
  }, 60000);

  it.each(['f2d', 'dxf', 'dwg'])('keeps copied sheets, reused names, field values and automatic or typed titles in %s', async (ext) => {
    const original = drawing();
    const sheet = original.layouts[0];
    const previous = 'Plan';
    Object.assign(sheet, { name: previous, title: '', autoTitle: undefined });
    const copy = { ...sheet, id: 'copy', name: 'Plan copy', title: 'North elevation' };
    original.layouts = [sheet, copy];
    for (const layout of original.layouts) {
      layout.paperEntities = [{
        ...makeBaseProps(original), type: 'text', position: { x: 40, y: 80 }, height: 4, rotation: 0, align: 'left',
        text: layout.name, fieldExpr: '%<\\AcVar Layout>%',
      }];
    }
    const doc = refreshDocumentFields({ ...original, layouts: [{ ...sheet, name: 'Detail' }, { ...copy, name: previous }] });
    const reopened = ext === 'f2d' ? deserializeProject(serializeProject(doc), 'Tegning1.f2d')
      : ext === 'dxf' ? viaDxf(doc) : await viaDwg(doc);
    expect(reopened.layouts.map((l) => l.name)).toEqual(['Detail', previous]);
    expect(reopened.layouts.map((l) => resolveSheetTitle(l, reopened.name))).toEqual(['Detail', 'North elevation']);
    for (const layout of reopened.layouts) {
      const field = layout.paperEntities?.find((e) => e.type === 'text');
      expect(field).toMatchObject({ text: layout.name });
      if (ext === 'f2d') expect(field?.fieldExpr).toBe('%<\\AcVar Layout>%');
    }
  });

  it.each(['UNTITLED DRAWING', 'Imported_DXF'])('keeps an explicitly typed legacy placeholder %s', async title => {
    const doc = drawing();
    Object.assign(doc.layouts[0], { name: 'Plan', ...typedSheetTitle(title) });
    for (const result of [doc, deserializeProject(serializeProject(doc), 'New.f2d'), viaDxf(doc), await viaDwg(doc)]) {
      expect(resolveSheetTitle(result.layouts[0], result.name)).toBe(title);
    }
  });

  it('autoTitle (not matching the filename) decides whether a title is automatic across .f2d, DXF, DWG, multi-sheet and beta.38 files', async () => {
    const roundTrip = async (doc: CadDocument, ext: 'f2d' | 'dxf' | 'dwg', name: string): Promise<CadDocument> => {
      if (ext === 'f2d') return deserializeProject(serializeProject({ ...doc, name }), `${name}.f2d`);
      if (ext === 'dxf') return parseDxf(writeDxf(doc), `${name}.dxf`);
      return (await parseDwg(serializeDrawingDwg(doc).bytes, `${name}.dwg`)).doc;
    };

    for (const ext of ['f2d', 'dxf', 'dwg'] as const) {
      // 1) User-typed title equal to the 1st filename ("Hal") or 2nd filename ("Hal-ny") survives 2 renames!
      for (const userTitle of ['Hal', 'Hal-ny'] as const) {
        const doc = createBlankDocument('Kilde', 'mm');
        doc.layouts[0].title = userTitle;
        doc.layouts[0].drawingNumber = 'A42';
        delete doc.layouts[0].autoTitle;
        // Sheet 2: untouched default; Sheet 3: deleted title ('').
        doc.layouts.push({ ...doc.layouts[1], id: 'layout-3', name: 'Snit', title: '', drawingNumber: 'A43' });
        delete doc.layouts[2].autoTitle;

        const r1 = await roundTrip(doc, ext, 'Hal');
        const r2 = await roundTrip(r1, ext, 'Hal-ny');
        const r3 = await roundTrip(r2, ext, 'Hal-slut');

        expect(r1.layouts[0].title, `${ext} ${userTitle} r1`).toBe(userTitle);
        expect(r2.layouts[0].title, `${ext} ${userTitle} r2`).toBe(userTitle);
        expect(r3.layouts[0].title, `${ext} ${userTitle} r3`).toBe(userTitle);
        expect(resolveSheetTitle(r3.layouts[0], r3.name), `${ext} ${userTitle} pdf`).toBe(userTitle);
        expect(r3.layouts[0].drawingNumber, `${ext} ${userTitle} dwgNo`).toBe('A42');

        // Untouched sheet 2 follows the opened filename on every reopen.
        expect(resolveSheetTitle(r1.layouts[1], r1.name), `${ext} untouched r1`).toBe('Hal');
        expect(resolveSheetTitle(r2.layouts[1], r2.name), `${ext} untouched r2`).toBe('Hal-ny');
        expect(resolveSheetTitle(r3.layouts[1], r3.name), `${ext} untouched r3`).toBe('Hal-slut');

        // Deleted title ('') on sheet 3 has no stuck user title (resolves to sheet/file name).
        expect(r3.layouts[2].title, `${ext} deleted r3`).not.toBe('Hal');
        expect(r3.layouts[2].title, `${ext} deleted r3 not old`).not.toBe('Hal-ny');
      }

      // 2) User-typed title = filename with NO other fields still survives DWG/DXF/f2d save & rename!
      const onlyTitle = createBlankDocument('Hal', 'mm');
      onlyTitle.layouts[0].title = 'Hal';
      delete onlyTitle.layouts[0].autoTitle;
      const ot1 = await roundTrip(onlyTitle, ext, 'Hal');
      const ot2 = await roundTrip(ot1, ext, 'Hal-ny');
      expect(ot2.layouts[0].title, `${ext} only-title r2`).toBe('Hal');
    }

    // 3) Legacy beta.38 DXF file (DESK2D_LAYOUTS_B64 without autoTitle): keeps a real title like "Hal", replaces "Imported_DXF".
    const legacyDoc = createBlankDocument('Hal', 'mm');
    legacyDoc.layouts[0].title = 'Hal';
    legacyDoc.layouts[1].title = 'Imported_DXF';
    // Inject a beta.38-style layout comment (no autoTitle property at all).
    const rawDxf = writeDxf(legacyDoc);
    const metaJson = JSON.stringify({
      primaryLayoutIdx: 0,
      paperBlockNames: ['*Paper_Space', '*Paper_Space0'],
      layouts: [
        { ...legacyDoc.layouts[0], paperEntities: undefined, title: 'Hal' },
        { ...legacyDoc.layouts[1], paperEntities: undefined, title: 'Imported_DXF' },
      ],
    });
    const b64 = btoa(metaJson);
    const beta38Dxf = rawDxf.replace(/^999\r?\nDESK2D_LAYOUTS_B64:.*$/m, `999\nDESK2D_LAYOUTS_B64:${b64}`);
    const openedLegacy = parseDxf(beta38Dxf, 'Hal-ny.dxf');
    expect(openedLegacy.layouts[0].title).toBe('Hal');
    expect(openedLegacy.layouts[1].title).toBe('Hal-ny');
  }, 60000);
});
