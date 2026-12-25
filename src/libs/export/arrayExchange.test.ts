import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  makeBaseProps,
  updateAssociativeArray,
  type AssociativeArrayMeta,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { getLibreDwg, parseDwg } from '@dwg/reader';
import { inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { serializeDrawingDwg } from './drawingDwg';
import { dimensionLinkLossNote, dwgLossQuestion, dwgLossQuestionFiles, saveDetail } from './saveNotice';

/**
 * dwg-moenster-advarsel-01 (K3): Save as DWG turned an associative array into loose objects without a word, and
 * ARRAYEDIT could not edit it after reopening. Arrays are now kept as DESK2D XDATA on their own objects in DWG and
 * DXF: Desk2D opens them as arrays again, other programs see ordinary objects. When another program changed a member,
 * the array opens as the loose objects in the file. What still cannot be kept is named with its count before saving.
 */

const pt = (x: number, y: number) => ({ x, y });

/** A rectangular array of circles, a polar array of a line and an arc, and a path array of circles along a line. */
function drawing(): CadDocument {
  const doc = createBlankDocument('Mønster', 'mm');
  const base = makeBaseProps(doc);
  const add = (list: CadEntity[], meta: AssociativeArrayMeta) => list.map((e) => ({ ...e, arrayMeta: meta }) as CadEntity);

  const c0 = { ...base, id: 'c0', type: 'circle', center: pt(0, 0), radius: 5 } as CadEntity;
  const rect: AssociativeArrayMeta = { arrayId: 'arr_rect', kind: 'rect', rows: 2, cols: 3, rowSpacing: 40, colSpacing: 50, sourceIds: ['c0'] };

  const l0 = { ...base, id: 'l0', type: 'line', p1: pt(300, 50), p2: pt(300, 80) } as CadEntity;
  const a0 = { ...base, id: 'a0', type: 'arc', center: pt(300, 0), radius: 30, startAngle: (80 * Math.PI) / 180, endAngle: (100 * Math.PI) / 180 } as CadEntity;
  const polar: AssociativeArrayMeta = { arrayId: 'arr_polar', kind: 'polar', center: pt(300, 0), count: 6, fillAngleDeg: 360, rotateItems: true, sourceIds: ['l0', 'a0'] };

  const path = { ...base, id: 'path', type: 'line', p1: pt(0, -200), p2: pt(400, -200) } as CadEntity;
  const p0 = { ...base, id: 'p0', type: 'circle', center: pt(0, -200), radius: 4 } as CadEntity;
  const pathCopies = createPathArray([p0], path, doc, 'count', 5, true);
  const along: AssociativeArrayMeta = {
    arrayId: 'arr_path', kind: 'path', pathEntityId: 'path', count: pathCopies.length + 1, rotateItems: true, sourceIds: ['p0'], pathMode: 'count',
  };

  doc.entities = [
    ...add([c0, ...createRectangularArray([c0], 2, 3, 40, 50)], rect),
    ...add([l0, a0, ...createPolarArray([l0, a0], pt(300, 0), 6, 360, true, doc)], polar),
    path,
    ...add([p0, ...pathCopies], along),
  ];
  return doc;
}

const byDxf = async (doc: CadDocument) => parseDxf(writeDxf(doc), 'Mønster.dxf');
const byDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'Mønster.dwg')).doc;

/** The arrays of a drawing as the user sees them: kind, member count and layout, keyed by kind. */
function arraysOf(doc: CadDocument) {
  const out = new Map<string, { meta: AssociativeArrayMeta; members: CadEntity[] }>();
  for (const e of doc.entities) {
    if (!e.arrayMeta) continue;
    const a = out.get(e.arrayMeta.arrayId) ?? { meta: e.arrayMeta, members: [] };
    a.members.push(e);
    out.set(e.arrayMeta.arrayId, a);
  }
  return new Map([...out.values()].map((a) => [a.meta.kind, a]));
}

/** Where the objects are, rounded, so two drawings can be compared whatever their ids and draw order. */
function picture(doc: CadDocument): string[] {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return doc.entities.map((e) => {
    if (e.type === 'circle') return `circle ${r(e.center.x)},${r(e.center.y)} r${r(e.radius)}`;
    if (e.type === 'line') return `line ${r(e.p1.x)},${r(e.p1.y)} ${r(e.p2.x)},${r(e.p2.y)}`;
    if (e.type === 'arc') return `arc ${r(e.center.x)},${r(e.center.y)} r${r(e.radius)}`;
    return e.type;
  }).sort();
}

const arrayIdOf = (doc: CadDocument, kind: AssociativeArrayMeta['kind']) => arraysOf(doc).get(kind)!.meta.arrayId;

/** What other programs read: the raw model space of a DWG. */
async function rawModel(bytes: Uint8Array) {
  const libredwg = await getLibreDwg();
  const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
  const { database } = libredwg.convertEx(ptr!);
  libredwg.dwg_free(ptr!);
  const blocks = database.tables.BLOCK_RECORD.entries as unknown as Array<{ name: string; entities?: Array<{ type: string }> }>;
  return { blocks, model: blocks.find((b) => b.name.toUpperCase() === '*MODEL_SPACE')?.entities ?? [] };
}

/** The DXF text as records (`0 TYPE` … up to the next `0`), so a test can edit it the way another program would. */
function dxfRecords(text: string): string[][] {
  const lines = text.split(/\r?\n/);
  const records: string[][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i].trim() === '0') records.push([]);
    records[records.length - 1]?.push(lines[i], lines[i + 1]);
  }
  return records;
}
const value = (rec: string[], code: number) => {
  for (let i = 0; i + 1 < rec.length; i += 2) if (Number(rec[i]) === code) return rec[i + 1].trim();
  return undefined;
};
const join = (records: string[][]) => records.map((r) => r.join('\n')).join('\n');

describe('Arrays through DWG and DXF', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  describe.each([['DWG', byDwg], ['DXF', byDxf]] as const)('%s', (_format, reopen) => {
    it('opens rectangular, polar and path arrays again as arrays (F1, F2)', async () => {
      const doc = drawing();
      const back = await reopen(doc);
      const arrays = arraysOf(back);
      expect([...arrays.keys()].sort()).toEqual(['path', 'polar', 'rect']);
      expect(arrays.get('rect')!.members).toHaveLength(6);
      expect(arrays.get('polar')!.members).toHaveLength(12);
      expect(arrays.get('path')!.members).toHaveLength(5);
      const rect = arrays.get('rect')!.meta;
      expect([rect.rows, rect.cols, rect.rowSpacing, rect.colSpacing]).toEqual([2, 3, 40, 50]);
      const polar = arrays.get('polar')!.meta;
      expect([polar.count, polar.fillAngleDeg, polar.rotateItems, polar.center]).toEqual([6, 360, true, pt(300, 0)]);
      const path = arrays.get('path')!.meta;
      expect([path.count, path.pathMode]).toEqual([5, 'count']);
      // The ids point at the objects of the opened drawing: the originals and the path curve.
      const ids = new Set(back.entities.map((e) => e.id));
      for (const { meta } of arrays.values()) for (const id of meta.sourceIds ?? []) expect(ids.has(id)).toBe(true);
      const curve = back.entities.find((e) => e.id === path.pathEntityId);
      expect(curve?.type).toBe('line');
      expect(curve?.arrayMeta).toBeUndefined();
      // The same picture as before.
      expect(picture(back)).toEqual(picture(doc));
    });

    it('ARRAYEDIT changes the reopened arrays exactly as in the original drawing (F1, F2)', async () => {
      const doc = drawing();
      const back = await reopen(doc);
      for (const [kind, patch] of [['rect', { cols: 4 }], ['polar', { count: 8 }], ['path', { count: 3 }]] as const) {
        const before = updateAssociativeArray(doc, arrayIdOf(doc, kind), patch);
        const after = updateAssociativeArray(back, arrayIdOf(back, kind), patch);
        expect(after.error, kind).toBeUndefined();
        expect(after.itemCount, kind).toBe(before.itemCount);
        expect(picture(after.doc), kind).toEqual(picture(before.doc));
      }
    });

    it('says nothing about arrays it keeps (F5)', async () => {
      const doc = drawing();
      if (_format === 'DWG') {
        const saved = serializeDrawingDwg(doc);
        expect(saved.notices).toEqual([]);
        expect(dwgLossQuestion(saved.notices, 'en')).toBeNull();
        expect(saved.info.map((n) => saveDetail(n, 'en'))).toContain('3 arrays stay editable in Desk2D. Other CAD programs show their objects one by one.');
      } else {
        const dxf = inspectDxfExport(doc, 'en');
        expect(dxf.arrayNotice).toBeUndefined();
        expect(dxf.notes).toEqual([]);
      }
    });
  });

  it('other programs see ordinary objects (F3)', async () => {
    const doc = drawing();
    const { model, blocks } = await rawModel(serializeDrawingDwg(doc).bytes);
    const types = model.map((e) => e.type).filter((t) => t !== 'VIEWPORT').sort();
    expect(new Set(types)).toEqual(new Set(['CIRCLE', 'LINE', 'ARC']));
    expect(types.filter((t) => t === 'CIRCLE')).toHaveLength(11);
    expect(blocks.filter((b) => !b.name.startsWith('*'))).toEqual([]);
    const records = dxfRecords(writeDxf(doc));
    const entities = records.slice(records.findIndex((r) => value(r, 2) === 'ENTITIES') + 1);
    const ends = entities.findIndex((r) => value(r, 0) === 'ENDSEC');
    const kinds = entities.slice(0, ends).map((r) => value(r, 0)).filter((k) => k !== 'VIEWPORT');
    expect(new Set(kinds)).toEqual(new Set(['CIRCLE', 'LINE', 'ARC']));
    // Every member carries Desk2D's data under its own application, which other programs keep and ignore.
    expect(entities.slice(0, ends).filter((r) => value(r, 1001) === 'DESK2D')).toHaveLength(24);
  });

  it('opens an array as loose objects when another program moved, erased or copied a member (F4)', () => {
    const records = dxfRecords(writeDxf(drawing()));
    // Moved: the rectangular copy at 50,0 → 55,0.
    const moved = records.map((r) => (value(r, 0) === 'CIRCLE' && value(r, 10) === '50' && value(r, 20) === '0' ? r.map((v, i) => (i > 0 && Number(r[i - 1]) === 10 ? '55' : v)) : r));
    // Erased: the last LINE of the polar array.
    const lines = moved.map((r, i) => [r, i] as const).filter(([r]) => value(r, 0) === 'LINE' && value(r, 1000) === 'ARRAY');
    const erased = moved.filter((_, i) => i !== lines[lines.length - 1][1]);
    // Copied: one path circle twice (another handle, same Desk2D data).
    const pathCircle = erased.findIndex((r) => value(r, 0) === 'CIRCLE' && value(r, 20) === '-200' && value(r, 10) === '100');
    const copy = erased[pathCircle].map((v, i) => (i > 0 && Number(erased[pathCircle][i - 1]) === 5 ? 'FFF0' : v));
    const edited = join([...erased.slice(0, pathCircle + 1), copy, ...erased.slice(pathCircle + 1)]);
    const back = parseDxf(edited, 'Mønster.dxf');
    expect(arraysOf(back).size).toBe(0);
    // Nothing is pulled to a new place: the drawing is exactly the file.
    const circles = back.entities.filter((e) => e.type === 'circle').map((e) => (e.type === 'circle' ? `${e.center.x},${e.center.y}` : ''));
    expect(circles).toContain('55,0');
    expect(circles).not.toContain('50,0');
    expect(circles.filter((c) => c === '100,-200')).toHaveLength(2);
    // One change only touches its own array.
    const onlyMoved = parseDxf(join(moved), 'Mønster.dxf');
    expect([...arraysOf(onlyMoved).keys()].sort()).toEqual(['path', 'polar']);
  });

  it('names an array it cannot keep, with its count, before a DWG or DXF save (F6)', async () => {
    const doc = drawing();
    const base = makeBaseProps(doc);
    // A patterned hatch is written as many lines: its array cannot be kept on the objects.
    const h0 = {
      ...base, id: 'h0', type: 'hatch', pattern: 'ANSI31', scale: 1, angle: 0,
      loops: [[pt(600, 0), pt(640, 0), pt(640, 40), pt(600, 40)]],
    } as unknown as CadEntity;
    const meta: AssociativeArrayMeta = { arrayId: 'arr_h', kind: 'rect', rows: 1, cols: 2, rowSpacing: 10, colSpacing: 60, sourceIds: ['h0'] };
    doc.entities.push(...[h0, ...createRectangularArray([h0], 1, 2, 10, 60)].map((e) => ({ ...e, arrayMeta: meta }) as CadEntity));
    const saved = serializeDrawingDwg(doc);
    const q = dwgLossQuestion(saved.notices, 'en');
    expect(q?.message).toContain('1 array is saved as separate objects. After the file is opened again, its objects can only be edited one by one.');
    expect(q?.alsoF2d).toBe('Also save a .f2d (recommended)');
    expect(saved.info.map((n) => saveDetail(n, 'en'))).toContain('3 arrays stay editable in Desk2D. Other CAD programs show their objects one by one.');
    expect(q?.message).not.toContain('Some Desk2D data');
    expect(dwgLossQuestion(saved.notices, 'da')?.message).toContain('1 mønster gemmes som separate objekter.');
    // The arrays it keeps still open as arrays; the hatch array opens as loose objects, as said.
    const back = await byDwg(doc);
    expect([...arraysOf(back).keys()].sort()).toEqual(['path', 'polar', 'rect']);
    expect(back.entities.filter((e) => e.type === 'hatch').every((e) => !e.arrayMeta)).toBe(true);
    // DXF writes a hatch as one HATCH object, which carries the array: nothing is said, and all four open as arrays.
    expect(inspectDxfExport(doc, 'en').arrayNotice).toBeUndefined();
    const dxfBack = await byDxf(doc);
    expect(new Set(dxfBack.entities.flatMap((e) => (e.arrayMeta ? [e.arrayMeta.arrayId] : []))).size).toBe(4);
    expect(updateAssociativeArray(dxfBack, 'arr_h', { cols: 3 }).itemCount).toBe(3);
  });

  it('names an array in a block or on a sheet before a DXF save (F6)', () => {
    const doc = drawing();
    const base = makeBaseProps(doc);
    const meta: AssociativeArrayMeta = { arrayId: 'arr_sheet', kind: 'rect', rows: 1, cols: 2, rowSpacing: 10, colSpacing: 20, sourceIds: ['s0'] };
    const s0 = { ...base, id: 's0', type: 'circle', center: pt(10, 10), radius: 2, arrayMeta: meta } as CadEntity;
    doc.layouts[0].paperEntities = [s0, ...createRectangularArray([s0], 1, 2, 10, 20).map((e) => ({ ...e, arrayMeta: meta }) as CadEntity)];
    expect(inspectDxfExport(doc, 'en').arrayNotice).toBe('DXF saves 1 array as separate objects. After the file is opened again, its objects can only be edited one by one. Save as .f2d to keep the array editable.');
    expect(dwgLossQuestion(serializeDrawingDwg(doc).notices, 'en')?.message).toContain('1 array is saved as separate objects.');
  });

  it('an array Desk2D itself can no longer rebuild is named, not promised (F6)', async () => {
    const doc = drawing();
    // A copy moved by hand: ARRAYEDIT refuses this array already, so the file cannot keep it either.
    doc.entities = doc.entities.map((e) => (e.type === 'circle' && e.center.x === 50 && e.center.y === 0 ? { ...e, center: pt(52, 0) } : e));
    expect(updateAssociativeArray(doc, 'arr_rect', {}).error).toBeDefined();
    const saved = serializeDrawingDwg(doc);
    expect(dwgLossQuestion(saved.notices, 'en')?.message).toContain('1 array is saved as separate objects.');
    expect(inspectDxfExport(doc, 'en').arrayNotice).toContain('DXF saves 1 array as separate objects.');
    for (const back of [await byDwg(doc), await byDxf(doc)]) expect([...arraysOf(back).keys()].sort()).toEqual(['path', 'polar']);
  });

  it('Batch, eTransmit and the DWG package name dimensions without a link and arrays with their count (F7)', () => {
    const notices = ['Arrays saved as separate objects (2)', dimensionLinkLossNote(3)];
    const files = dwgLossQuestionFiles([
      { fileName: 'Plan.dwg', notices },
      { fileName: 'Snit.dwg', notices: [dimensionLinkLossNote(1)] },
    ], 'en')!;
    expect(files.message).toBe('Not everything is kept in the DWG files: Plan.dwg (2 arrays as separate objects and 3 dimensions as fixed dimensions); Snit.dwg (1 dimension as a fixed dimension).');
    // The package dialog shows the one-file question as its notice.
    const one = dwgLossQuestion(notices, 'en')!;
    expect(one.message).toContain('2 arrays are saved as separate objects.');
    expect(one.message).toContain('3 dimensions are saved as fixed dimensions');
    expect(one.message).not.toContain('Some Desk2D data');
    expect(saveDetail('Arrays saved as separate objects (2)', 'da')).toBe('2 mønstre gemt som separate objekter');
  });

  it('every UI language has the new texts (F10)', () => {
    const keys = ['arrayExchange.dwgAsk.one', 'arrayExchange.dwgAsk.many', 'arrayExchange.part.one', 'arrayExchange.part.many',
      'arrayExchange.dxf.one', 'arrayExchange.dxf.many', 'arrayExchange.log.one', 'arrayExchange.log.many',
      'arrayExchange.kept.one', 'arrayExchange.kept.many', 'dimLinkLoss.part.one', 'dimLinkLoss.part.many'];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of keys) {
        const text = tUi(key, lang);
        expect(text, `${lang} ${key}`).not.toBe(key);
        expect(text, `${lang} ${key}`).not.toMatch(/AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD/i);
      }
    }
  });
});
