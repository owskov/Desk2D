import { describe, expect, it } from 'vitest';
import { parseDxf, parseDxfWithStats, writeDxf } from '@dxf/index';
import type { CadDocument, InsertEntity } from './index';
import type { Point2D } from '@geom/index';

/**
 * blok-beskaering-01: a block clipped with XCLIP in another program. Facit: AutoCAD LT 2027 Core Console, synthetic
 * drawing (private facit, 25/12): block B with base point (10,5) and lines y = 0, 10, 20 from x 0 to 100; each copy is
 * clipped with XCLIP. The numbers of each SPATIAL_FILTER below are the ones that program wrote.
 */
type Clip = {
  handle: string; insert: { x: number; y: number; sx?: number; sy?: number; rot?: number };
  points: Point2D[]; inverse: number[]; transform?: number[]; on?: 0 | 1; front?: number; back?: number;
  inverted?: { drawn: Point2D[] };
};
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const KEYHOLE = [
  { x: 10, y: 215.99996 }, { x: 10, y: 194.00004 }, { x: 40, y: 194.00004 }, { x: 40, y: 215.99996 }, { x: 40, y: 216 },
  { x: 95, y: 216 }, { x: 95, y: 194 }, { x: -15, y: 194 }, { x: -15, y: 216 }, { x: 39.99996, y: 216 }, { x: 39.99996, y: 215.99996 },
];
export const ACAD_CLIPS: Clip[] = [
  { handle: '100', insert: { x: 0, y: 0 }, points: [{ x: -20, y: -10 }, { x: 40, y: 20 }], inverse: [1, 0, 0, 10, 0, 1, 0, 5, 0, 0, 1, 0] },
  { handle: '110', insert: { x: 200, y: 100, sx: 2, sy: 1.5, rot: 30 }, points: [{ x: 150, y: 80 }, { x: 260, y: 160 }],
    inverse: [0.43301270189221935, 0.25, 0, -101.60254037844388, -0.33333333333333326, 0.5773502691896258, 0, 13.931639747704068, 0, 0, 1, 0] },
  { handle: '120', insert: { x: 0, y: 100 }, points: [{ x: -20, y: 90 }, { x: 60, y: 90 }, { x: 30, y: 130 }], inverse: [1, 0, 0, 10, 0, 1, 0, -95, 0, 0, 1, 0] },
  { handle: '130', insert: { x: 0, y: 200 }, points: KEYHOLE, inverse: [1, 0, 0, 10, 0, 1, 0, -195, 0, 0, 1, 0],
    inverted: { drawn: [{ x: 10, y: 190 }, { x: 40, y: 220 }] } },
  { handle: '140', insert: { x: 0, y: 300 }, points: [{ x: -20, y: 290 }, { x: 40, y: 320 }], inverse: [1, 0, 0, 10, 0, 1, 0, -295, 0, 0, 1, 0], on: 0 },
  { handle: '150', insert: { x: 0, y: 400 }, points: [{ x: -20, y: 390 }, { x: 40, y: 420 }], inverse: [1, 0, 0, 10, 0, 1, 0, -395, 0, 0, 1, 0], front: 5, back: -5 },
  // Clipped in a UCS with origin (100,0) turned 30°: the boundary is in UCS coordinates (acad2, U1).
  { handle: '160', insert: { x: 0, y: 500 }, points: [{ x: -120, y: -10 }, { x: -60, y: 20 }], inverse: [1, 0, 0, 10, 0, 1, 0, -495, 0, 0, 1, 0],
    transform: [0.8660254037844387, 0.5, 0, -86.60254037844386, -0.5, 0.8660254037844387, 0, 50, 0, 0, 1, 0] },
];

function pairs(...rows: (string | number)[]): string[] {
  return rows.map(String);
}

/** A DXF as AutoCAD writes a block clip (INSERT → ACAD_XDICTIONARY → ACAD_FILTER → SPATIAL → SPATIAL_FILTER). */
export function acadClipDxf(clips: readonly Clip[] = ACAD_CLIPS): string {
  const out: string[] = [];
  out.push(...pairs(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1032', 9, '$INSUNITS', 70, 4, 9, '$HANDSEED', 5, 'FFFF', 0, 'ENDSEC'));
  out.push(...pairs(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 5, 2, 100, 'AcDbSymbolTable', 70, 1,
    0, 'LAYER', 5, 10, 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS', 0, 'ENDTAB',
    0, 'TABLE', 2, 'BLOCK_RECORD', 5, 1, 100, 'AcDbSymbolTable', 70, 2,
    0, 'BLOCK_RECORD', 5, '1F', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space',
    0, 'BLOCK_RECORD', 5, '1E', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, 'B', 0, 'ENDTAB', 0, 'ENDSEC'));
  out.push(...pairs(0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 5, 20, 330, '1E', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, 'B', 70, 0,
    10, 10, 20, 5, 30, 0, 3, 'B'));
  let h = 0x22;
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    out.push(...pairs(0, 'LINE', 5, (h++).toString(16).toUpperCase(), 330, '1E', 100, 'AcDbEntity', 8, '0', 100, 'AcDbLine',
      10, x1, 20, y1, 30, 0, 11, x2, 21, y2, 31, 0));
  line(0, 0, 100, 0); line(0, 10, 100, 10); line(0, 20, 100, 20); line(0, 0, 0, 20); line(100, 0, 100, 20);
  out.push(...pairs(0, 'ENDBLK', 5, 21, 330, '1E', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd', 0, 'ENDSEC'));
  out.push(...pairs(0, 'SECTION', 2, 'ENTITIES'));
  const hex = (base: string, add: number) => (parseInt(base, 16) + add).toString(16).toUpperCase();
  for (const c of clips) {
    out.push(...pairs(0, 'INSERT', 5, c.handle, 102, '{ACAD_XDICTIONARY', 360, hex(c.handle, 1), 102, '}', 330, '1F', 100, 'AcDbEntity', 8, '0',
      100, 'AcDbBlockReference', 2, 'B', 10, c.insert.x, 20, c.insert.y, 30, 0));
    if (c.insert.sx !== undefined) out.push(...pairs(41, c.insert.sx, 42, c.insert.sy ?? 1, 43, 1));
    if (c.insert.rot !== undefined) out.push(...pairs(50, c.insert.rot));
  }
  out.push(...pairs(0, 'ENDSEC', 0, 'SECTION', 2, 'OBJECTS', 0, 'DICTIONARY', 5, 'C', 330, 0, 100, 'AcDbDictionary', 281, 1));
  for (const c of clips) {
    const xd = hex(c.handle, 1), fd = hex(c.handle, 2), sf = hex(c.handle, 3), sx = hex(c.handle, 4), xr = hex(c.handle, 5);
    out.push(...pairs(0, 'DICTIONARY', 5, xd, 330, c.handle, 100, 'AcDbDictionary', 280, 1, 281, 1, 3, 'ACAD_FILTER', 360, fd));
    out.push(...pairs(0, 'DICTIONARY', 5, fd, 102, '{ACAD_REACTORS', 330, xd, 102, '}', 330, xd, 100, 'AcDbDictionary', 280, 1, 281, 1, 3, 'SPATIAL', 360, sf));
    out.push(...pairs(0, 'SPATIAL_FILTER', 5, sf));
    if (c.inverted) out.push(...pairs(102, '{ACAD_XDICTIONARY', 360, sx, 102, '}'));
    out.push(...pairs(102, '{ACAD_REACTORS', 330, fd, 102, '}', 330, fd, 100, 'AcDbFilter', 100, 'AcDbSpatialFilter', 70, c.points.length));
    for (const p of c.points) out.push(...pairs(10, p.x, 20, p.y));
    out.push(...pairs(210, 0, 220, 0, 230, 1, 11, c.transform ? 100 : 0, 21, 0, 31, 0, 71, c.on ?? 1));
    out.push(...pairs(72, c.front !== undefined ? 1 : 0));
    if (c.front !== undefined) out.push(...pairs(40, c.front));
    out.push(...pairs(73, c.back !== undefined ? 1 : 0));
    if (c.back !== undefined) out.push(...pairs(41, c.back));
    for (const v of [...c.inverse, ...(c.transform ?? ID)]) out.push(...pairs(40, v));
    if (c.inverted) {
      out.push(...pairs(0, 'DICTIONARY', 5, sx, 330, sf, 100, 'AcDbDictionary', 280, 1, 281, 1, 3, 'ACAD_XREC_ROUNDTRIP', 360, xr));
      out.push(...pairs(0, 'XRECORD', 5, xr, 102, '{ACAD_REACTORS', 330, sx, 102, '}', 330, sx, 100, 'AcDbXrecord', 280, 1,
        102, 'ACAD_INVERTEDCLIP_ROUNDTRIP'));
      for (const p of c.inverted.drawn) out.push(...pairs(10, p.x, 20, p.y, 30, 0));
      out.push(...pairs(102, 'ACAD_INVERTEDCLIP_ROUNDTRIP_COMPARE'));
      for (const p of c.points) out.push(...pairs(10, p.x, 20, p.y, 30, 0));
    }
  }
  out.push(...pairs(0, 'ENDSEC', 0, 'EOF'));
  return out.join('\r\n') + '\r\n';
}

const inserts = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
const round = (poly: readonly Point2D[] | undefined) => poly?.map((p) => ({ x: +p.x.toFixed(6), y: +p.y.toFixed(6) }));
const rect = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];

describe('a block clipped with XCLIP in another program (DXF)', () => {
  it('shows the clip of each copy where that program shows it', () => {
    const { doc, replaced } = parseDxfWithStats(acadClipDxf(), 'acad-clip.dxf');
    const [i1, i2, i3, i4, i5, i6, u1] = inserts(doc);
    expect(round(i1.clipPolygon)).toEqual(rect(-20, -10, 40, 20));
    // Turned and scaled copy: the clip stays on the rectangle that was drawn in the drawing.
    expect(round(i2.clipPolygon)).toEqual(rect(150, 80, 260, 160));
    expect(round(i3.clipPolygon)).toEqual([{ x: -20, y: 90 }, { x: 60, y: 90 }, { x: 30, y: 130 }]);
    // Inverted: the outline of what stays visible, as the file has it; the drawn rectangle is kept.
    expect(round(i4.clipPolygon)).toEqual(KEYHOLE);
    expect(i4.clipFilter?.inverted).toEqual([{ x: 10, y: 190 }, { x: 40, y: 220 }]);
    // Turned off: the whole copy shows, the boundary is kept.
    expect(i5.clipPolygon).toBeUndefined();
    expect(i5.clipFilter?.off).toBe(true);
    expect(round(i6.clipPolygon)).toEqual(rect(-20, 390, 40, 420));
    expect([i6.clipFilter?.front, i6.clipFilter?.back]).toEqual([5, -5]);
    // UCS clip: the UCS rectangle in the drawing (origin 100,0 turned 30°).
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const ucs = (x: number, y: number) => ({ x: +(100 + x * c - y * s).toFixed(6), y: +(500 + x * s + y * c - 500).toFixed(6) });
    expect(round(u1.clipPolygon)).toEqual([ucs(-120, -10), ucs(-60, -10), ucs(-60, 20), ucs(-120, 20)]);
    // Only the clip planes need a word on opening.
    expect(replaced.blockClips).toEqual({ planes: ['B'], unshown: [], unreadable: [] });
  });

  it('writes the same clips back, and the same file opens with the same clips again', () => {
    const doc = parseDxf(acadClipDxf(), 'acad-clip.dxf');
    const text = writeDxf(doc, { xrefsAsBlocks: true });
    expect(text.match(/SPATIAL_FILTER/g)?.length).toBe(ACAD_CLIPS.length);
    expect(text).toContain('ACAD_INVERTEDCLIP_ROUNDTRIP_COMPARE');
    const again = parseDxf(text, 'again.dxf');
    const a = inserts(doc), b = inserts(again);
    expect(b.map((e) => round(e.clipPolygon))).toEqual(a.map((e) => round(e.clipPolygon)));
    expect(b.map((e) => [e.clipFilter?.off ?? false, e.clipFilter?.front, e.clipFilter?.back, e.clipFilter?.inverted]))
      .toEqual(a.map((e) => [e.clipFilter?.off ?? false, e.clipFilter?.front, e.clipFilter?.back, e.clipFilter?.inverted]));
    // Not exploded: the copies stay copies of B.
    expect(b.map((e) => e.blockName)).toEqual(a.map(() => 'B'));
  });
});

describe('a block clipped with XCLIP in another program (DWG)', () => {
  it('writes the clips to DWG as SPATIAL_FILTER, and the DWG opens with the same clips', async () => {
    const { serializeDrawingDwg } = await import('@export/drawingDwg');
    const { parseDwg } = await import('@dwg/reader');
    const doc = parseDxf(acadClipDxf(), 'acad-clip.dxf');
    const { bytes, notices } = serializeDrawingDwg(doc);
    // Nothing is lowered to loose lines any more.
    expect(notices.filter((n) => /insert|block/i.test(n))).toEqual([]);
    const again = (await parseDwg(bytes, 'again.dwg')).doc;
    const a = inserts(doc), b = inserts(again);
    expect(b.map((e) => e.blockName)).toEqual(a.map(() => 'B'));
    expect(b.map((e) => round(e.clipPolygon))).toEqual(a.map((e) => round(e.clipPolygon)));
    expect(b.map((e) => [e.clipFilter?.off ?? false, e.clipFilter?.front, e.clipFilter?.back, e.clipFilter?.inverted]))
      .toEqual(a.map((e) => [e.clipFilter?.off ?? false, e.clipFilter?.front, e.clipFilter?.back, e.clipFilter?.inverted]));
  });
});

describe('a clip Desk2D cannot show or read is never lost without a word', () => {
  // Clipped with a front and back plane, in a view turned about X (not in plan), and one whose filter is not readable.
  const TILTED = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
  const file = () => acadClipDxf([ACAD_CLIPS[5], { ...ACAD_CLIPS[0], transform: TILTED }, { ...ACAD_CLIPS[2], handle: '170' }])
    .replace('0\r\nSPATIAL_FILTER\r\n5\r\n173\r\n', '0\r\nUNKNOWN_FILTER\r\n5\r\n173\r\n');

  it('says on opening which clips are not shown, cannot be read or have clip planes', async () => {
    const { blockClipOpenNote } = await import('./blockClip');
    const { doc, replaced } = parseDxfWithStats(file(), 'plan.dxf');
    expect(replaced.blockClips).toEqual({ planes: ['B'], unshown: ['B'], unreadable: ['B'] });
    const [planes, tilted, unreadable] = inserts(doc);
    expect(planes.clipPolygon).toBeDefined();
    expect(tilted.clipPolygon).toBeUndefined();
    expect(tilted.clipFilter?.transform).toEqual(TILTED);
    expect(unreadable.clipPolygon).toBeUndefined();
    expect(unreadable.clipUnreadable).toBe(true);
    const en = blockClipOpenNote(replaced.blockClips, 'plan.dxf', 'en') ?? '';
    expect(en).toContain('The clip of 1 block in plan.dxf (B) could not be read, so the block is shown whole. Saving asks before the clip is lost.');
    expect(en).toContain('1 block in plan.dxf (B) is clipped in a view other than plan view');
    expect(en).toContain('front and back clip planes');
    expect(blockClipOpenNote(replaced.blockClips, 'plan.dxf', 'da')).toContain('Afskæringen af 1 blok i plan.dxf (B) kunne ikke læses');
    expect(blockClipOpenNote(undefined, 'plan.dxf', 'en')).toBeNull();
  });

  it('keeps the clip it cannot show when saving, and asks before the unreadable clip is lost (DXF and DWG)', async () => {
    const { inspectDxfExport } = await import('@dxf/index');
    const { serializeDrawingDwg } = await import('@export/drawingDwg');
    const { dwgLossQuestion } = await import('@export/saveNotice');
    const { parseDwg } = await import('@dwg/reader');
    const doc = parseDxf(file(), 'plan.dxf');
    expect(inspectDxfExport(doc, 'en').arrayNotice)
      .toContain('The clip of 1 block (B) could not be read when the file was opened, so the block is saved whole without it.');
    const text = writeDxf(doc, { xrefsAsBlocks: true });
    expect(text.match(/SPATIAL_FILTER/g)?.length).toBe(2);
    const again = inserts(parseDxf(text, 'again.dxf'));
    expect(again[1].clipFilter?.transform).toEqual(TILTED);
    expect([again[0].clipFilter?.front, again[0].clipFilter?.back]).toEqual([5, -5]);
    const { bytes, notices } = serializeDrawingDwg(doc);
    expect(dwgLossQuestion(notices, 'en')?.message).toContain('The clip of 1 block (B) could not be read when the file was opened');
    const dwg = inserts((await parseDwg(bytes, 'again.dwg')).doc);
    expect(dwg[1].clipFilter?.transform).toEqual(TILTED);
    expect([dwg[0].clipFilter?.front, dwg[0].clipFilter?.back]).toEqual([5, -5]);
  });
});

describe('a block clip in a Desk2D project (.f2d)', () => {
  it('keeps the file clip, turned off and inverted clips included, through save and open', async () => {
    const { serializeProject, deserializeProject } = await import('@export/projectIO');
    const doc = parseDxf(acadClipDxf(), 'acad-clip.dxf');
    const again = deserializeProject(serializeProject(doc), 'again');
    expect(inserts(again).map((e) => [round(e.clipPolygon), e.clipFilter]))
      .toEqual(inserts(doc).map((e) => [round(e.clipPolygon), e.clipFilter]));
  });
});

describe('a clip that could not be read and a picture in the same save', () => {
  it('asks once, naming both, for DXF and DWG', async () => {
    const { inspectDxfExport } = await import('@dxf/index');
    const { serializeDrawingDwg } = await import('@export/drawingDwg');
    const { dwgLossQuestion } = await import('@export/saveNotice');
    const { makeBaseProps } = await import('./index');
    const TILTED = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
    const doc = parseDxf(acadClipDxf([{ ...ACAD_CLIPS[0], transform: TILTED }, { ...ACAD_CLIPS[2], handle: '170' }])
      .replace('0\r\nSPATIAL_FILTER\r\n5\r\n173\r\n', '0\r\nUNKNOWN_FILTER\r\n5\r\n173\r\n'), 'plan.dxf');
    doc.entities.push({ ...makeBaseProps(doc), id: 'img', type: 'image', name: 'scan.png', position: { x: 700, y: 300 }, width: 100, height: 50,
      rotation: 0, opacity: 1, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=' } as CadDocument['entities'][number]);
    const dxf = inspectDxfExport(doc, 'en').arrayNotice ?? '';
    expect(dxf).toContain('scan.png');
    expect(dxf).toContain('The clip of 1 block (B) could not be read when the file was opened');
    const q = dwgLossQuestion(serializeDrawingDwg(doc).notices, 'en')?.message ?? '';
    expect(q).toContain('scan.png');
    expect(q).toContain('The clip of 1 block (B) could not be read when the file was opened');
  });
});
