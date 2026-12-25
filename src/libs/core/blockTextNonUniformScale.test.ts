/**
 * Text in a block inserted with different X and Y scales keeps the height of the Y scale and gets the X scale as a
 * width factor, seen in the text's own direction (block B with scale 2,1: height 2.5 and width factor 2, not 3.75).
 *
 * Synthetic drawing (public, made here). The expected values come from AutoCAD LT 2027 (`accoreconsole`): the same
 * block was made there, inserted with `-INSERT` (so AutoCAD made the ATTRIBs), exploded, and every TEXT, ATTRIB and
 * HATCH read with `entget`. B holds TEXT T0 (height 2.5), T90 (90°), T30 (30°), TW (width factor 0.8, oblique 15°),
 * MTEXT M0 and M90, attribute fields A, A90 and A30 and an ANSI31 hatch with scale 1 and angle 0. O holds B with
 * scale 2,1.
 */
import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity, HatchEntity, InsertEntity, MTextEntity, TextEntity } from '@core/index';
import { createDefaultLayouts, explodeEntity, resolveBlockAttributeTexts, resolveInsertEntities } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import { exportDocumentToPdf } from '@export/pdfExporter';

const DEG = Math.PI / 180;

const DXF = [
  0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1027', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS',
  0, 'BLOCK', 8, '0', 2, 'B', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'B',
  0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0,
  0, 'TEXT', 8, '0', 10, 0, 20, 0, 30, 0, 40, 2.5, 1, 'T0', 50, 0,
  0, 'TEXT', 8, '0', 10, 10, 20, 0, 30, 0, 40, 2.5, 1, 'T90', 50, 90,
  0, 'TEXT', 8, '0', 10, 20, 20, 0, 30, 0, 40, 2.5, 1, 'T30', 50, 30,
  0, 'TEXT', 8, '0', 10, 30, 20, 0, 30, 0, 40, 2.5, 1, 'TW', 50, 0, 41, 0.8, 51, 15,
  0, 'MTEXT', 8, '0', 10, 0, 20, 10, 30, 0, 40, 2.5, 41, 20, 71, 1, 1, 'M0',
  0, 'MTEXT', 8, '0', 10, 30, 20, 10, 30, 0, 40, 2.5, 41, 20, 71, 1, 1, 'M90', 50, 90,
  0, 'ATTDEF', 8, '0', 10, 0, 20, -10, 30, 0, 40, 2.5, 1, 'AV', 3, 'A?', 2, 'A', 70, 0,
  0, 'ATTDEF', 8, '0', 10, 10, 20, -10, 30, 0, 40, 2.5, 1, 'AV90', 3, 'A90?', 2, 'A90', 70, 0, 50, 90,
  0, 'ATTDEF', 8, '0', 10, 20, 20, -10, 30, 0, 40, 2.5, 1, 'AV30', 3, 'A30?', 2, 'A30', 70, 0, 50, 30,
  0, 'ENDBLK', 8, '0',
  0, 'BLOCK', 8, '0', 2, 'O', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'O',
  0, 'INSERT', 8, '0', 2, 'B', 10, 0, 20, 0, 30, 0, 41, 2, 42, 1, 50, 0,
  0, 'ENDBLK', 8, '0',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'INSERT', 8, '0', 2, 'B', 10, 100, 20, 0, 30, 0, 41, 2, 42, 1, 50, 0,
  0, 'ENDSEC',
  0, 'EOF',
].join('\n') + '\n';

/** One copy of B (or O), made in Desk2D: its fields show their default values. */
function docWith(blockName: string, x: number, y: number, sx: number, sy: number, rotDeg: number): { doc: CadDocument; ins: InsertEntity } {
  const doc = parseDxf(DXF, 'block-text-scale.dxf');
  const proto = doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
  const ins: InsertEntity = {
    ...proto,
    id: 'case',
    blockName,
    position: { x, y },
    scaleX: sx,
    scaleY: sy,
    rotation: rotDeg * DEG,
    attributes: blockName === 'B' ? { A: 'AV', A90: 'AV90', A30: 'AV30' } : undefined,
    exactAttributes: undefined,
    attributeOverrides: undefined,
  };
  const hatch: HatchEntity = {
    id: 'h1', type: 'hatch', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, pattern: 'ANSI31', scale: 1, angle: 0,
    loops: [[{ x: 0, y: -30 }, { x: 10, y: -30 }, { x: 10, y: -20 }, { x: 0, y: -20 }]],
  };
  doc.blocks.B.entities.push(hatch);
  doc.entities = [ins];
  return { doc, ins };
}

interface Facit { h: number; wf: number; rot: number; obl: number }
const F = (h: number, wf: number, rot: number, obl = 0): Facit => ({ h, wf, rot, obl });

/** AutoCAD LT 2027 values (TEXT after EXPLODE; the ATTRIBs of `-INSERT` have the same values as T0, T90 and T30). */
const CASES: Array<{ name: string; block: string; sx: number; sy: number; rot: number; mirrored?: boolean; t: Record<string, Facit> }> = [
  { name: 'scale 2,1', block: 'B', sx: 2, sy: 1, rot: 0, t: {
    T0: F(2.5, 2, 0), T90: F(5, 0.5, 90), T30: F(2.773501, 1.625, 16.1021, -33.0045), TW: F(2.414815, 1.656442, 0, 28.1868) } },
  { name: 'scale 1,3', block: 'B', sx: 1, sy: 3, rot: 0, t: {
    T0: F(7.5, 0.333333, 0), T90: F(2.5, 3, 90), T30: F(4.330127, 1, 60, 49.1066), TW: F(7.244444, 0.276074, 0, 5.1039) } },
  { name: 'scale 2,1 turned 30°', block: 'B', sx: 2, sy: 1, rot: 30, t: {
    T0: F(2.5, 2, 30), T90: F(5, 0.5, 120), T30: F(2.773501, 1.625, 46.1021, -33.0045), TW: F(2.414815, 1.656442, 30, 28.1868) } },
  // AutoCAD keeps mirrored text mirrored (flag 4); Desk2D keeps it readable, so only the direction modulo 180° is the same.
  { name: 'scale -2,1 (mirrored)', block: 'B', sx: -2, sy: 1, rot: 0, mirrored: true, t: {
    T0: F(2.5, 2, 180), T90: F(5, 0.5, 90), T30: F(2.773501, 1.625, 163.8979, 0), TW: F(2.414815, 1.656442, 180, 15) } },
  { name: 'scale 2,-1 (mirrored)', block: 'B', sx: 2, sy: -1, rot: 0, mirrored: true, t: {
    T0: F(2.5, 2, 0), T90: F(5, 0.5, 270), T30: F(2.773501, 1.625, 343.8979, 0), TW: F(2.414815, 1.656442, 0, 15) } },
  { name: 'scale -2,1 turned 45° (mirrored)', block: 'B', sx: -2, sy: 1, rot: 45, mirrored: true, t: {
    T0: F(2.5, 2, 225), T90: F(5, 0.5, 135), T30: F(2.773501, 1.625, 208.8979, 0), TW: F(2.414815, 1.656442, 225, 15) } },
  { name: 'nested: O (1, 1.5, 90°) holding B (2, 1)', block: 'O', sx: 1, sy: 1.5, rot: 90, t: {
    T0: F(3.75, 1.333333, 90), T90: F(5, 0.75, 180), T30: F(3.973597, 1.1875, 113.4132, -14.1759), TW: F(3.622222, 1.104295, 90, 19.6601) } },
];

const deg360 = (r: number) => ((((r / DEG) % 360) + 360) % 360);
function expectAngle(actualRad: number, expectedDeg: number, mod: number) {
  const d = (((deg360(actualRad) - expectedDeg) % mod) + mod) % mod;
  expect(Math.min(d, mod - d)).toBeLessThan(1e-3);
}
function expectFrame(t: TextEntity, f: Facit, mirrored = false) {
  expect(t.height).toBeCloseTo(f.h, 5);
  expect(t.widthFactor ?? 1).toBeCloseTo(f.wf, 5);
  expectAngle(t.rotation, f.rot, mirrored ? 180 : 360);
  expect(t.obliqueDeg ?? 0).toBeCloseTo(f.obl, 3);
}
const byText = (list: readonly CadEntity[], text: string) =>
  list.find((e): e is TextEntity => e.type === 'text' && e.text === text);

describe('text in a block with different X and Y scales (AutoCAD LT facit)', () => {
  for (const c of CASES) {
    it(`TEXT and MTEXT on screen: ${c.name}`, () => {
      const { doc, ins } = docWith(c.block, 500, 0, c.sx, c.sy, c.rot);
      const shown = resolveInsertEntities(ins, doc);
      for (const [name, f] of Object.entries(c.t)) {
        const t = byText(shown, name);
        expect(t, name).toBeDefined();
        expectFrame(t!, f, c.mirrored);
      }
      // MTEXT becomes TEXT with the same height and width factor as TEXT in the same direction, as AutoCAD's EXPLODE.
      expectFrame(byText(shown, 'M0')!, c.t.T0, c.mirrored);
      expectFrame(byText(shown, 'M90')!, c.t.T90, c.mirrored);
      expect(shown.some((e) => e.type === 'mtext')).toBe(false);
    });

    if (c.block === 'B') {
      it(`new attributes: ${c.name}`, () => {
        const { doc, ins } = docWith(c.block, 500, 0, c.sx, c.sy, c.rot);
        const att = resolveBlockAttributeTexts(ins, doc.blocks.B);
        expectFrame(byText(att, 'AV')!, c.t.T0, c.mirrored);
        expectFrame(byText(att, 'AV90')!, c.t.T90, c.mirrored);
        expectFrame(byText(att, 'AV30')!, c.t.T30, c.mirrored);
      });
    }
  }

  it('the MTEXT line sits on AutoCAD\'s baseline', () => {
    const { doc, ins } = docWith('B', 100, 0, 2, 1, 0);
    const m0 = byText(resolveInsertEntities(ins, doc), 'M0')!;
    expect(m0.position.x).toBeCloseTo(100, 6);
    expect(m0.position.y).toBeCloseTo(7.5, 6);
    const s13 = docWith('B', 100, 100, 1, 3, 0);
    const m13 = byText(resolveInsertEntities(s13.ins, s13.doc), 'M0')!;
    expect(m13.position.y).toBeCloseTo(122.5, 6);
    const m90 = byText(resolveInsertEntities(ins, doc), 'M90')!;
    expect(m90.position.x).toBeCloseTo(165, 6);
    expect(m90.position.y).toBeCloseTo(10, 6);
  });

  it('EXPLODE gives what is shown', () => {
    const { doc, ins } = docWith('B', 100, 0, 2, 1, 0);
    const parts = explodeEntity(ins, doc)!;
    expectFrame(byText(parts, 'T0')!, F(2.5, 2, 0));
    expectFrame(byText(parts, 'T30')!, F(2.773501, 1.625, 16.1021, -33.0045));
    expectFrame(byText(parts, 'M0')!, F(2.5, 2, 0));
    expectFrame(byText(parts, 'AV')!, F(2.5, 2, 0));
  });

  it('SVG and PDF draw the copy exactly as its exploded parts', () => {
    const { doc, ins } = docWith('B', 100, 0, 2, 1, 30);
    const parts = { ...doc, entities: explodeEntity(ins, doc)! };
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('scale(2 1)');
    expect(svg).toBe(exportDocumentToSvg(parts));
    const layout = createDefaultLayouts('mm')[0];
    const texts = (d: CadDocument) => new TextDecoder('latin1').decode(exportDocumentToPdf(d, layout)).match(/BT [^\n]*? ET/g);
    expect(texts(doc)?.some((t) => t.includes('200 Tz') && t.includes('(T0)'))).toBe(true);
    expect(texts(doc)).toEqual(texts(parts));
  });

  it('hatch in a block with different scales keeps its pattern scale and angle, as AutoCAD; equal scales still scale it', () => {
    for (const [sx, sy, rot] of [[2, 1, 0], [1, 3, 0], [2, 1, 30], [-2, 1, 0]]) {
      const { doc, ins } = docWith('B', 100, 0, sx, sy, rot);
      const h = resolveInsertEntities(ins, doc).find((e): e is HatchEntity => e.type === 'hatch')!;
      expect(h.scale).toBeCloseTo(1, 9);
      expect(h.angle).toBeCloseTo(0, 9);
    }
    const { doc, ins } = docWith('B', 100, 0, 2, 2, 0);
    expect(resolveInsertEntities(ins, doc).find((e): e is HatchEntity => e.type === 'hatch')!.scale).toBeCloseTo(2, 9);
  });

  it('equal scales are unchanged: height times the scale, no width factor added, MTEXT stays MTEXT', () => {
    const { doc, ins } = docWith('B', 400, 0, 2, 2, 0);
    const shown = resolveInsertEntities(ins, doc);
    const t0 = byText(shown, 'T0')!;
    expect(t0.height).toBe(5);
    expect('widthFactor' in t0 ? t0.widthFactor : undefined).toBeUndefined();
    expect(t0.obliqueDeg ?? 0).toBe(0);
    const tw = byText(shown, 'TW')!;
    expect(tw.height).toBe(5);
    expect(tw.widthFactor).toBe(0.8);
    expect(tw.obliqueDeg).toBe(15);
    const m0 = shown.find((e): e is MTextEntity => e.type === 'mtext' && e.text === 'M0')!;
    expect(m0.height).toBe(5);
    expect(resolveBlockAttributeTexts(ins, doc.blocks.B).find((t) => t.text === 'AV')!.height).toBe(5);
  });

  it('DXF: exploded text and new ATTRIBs are saved with height 2.5 and width factor 2', () => {
    const { doc, ins } = docWith('B', 100, 0, 2, 1, 0);
    const kept = parseDxf(writeDxf(doc), 'kept.dxf');
    const back = kept.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(back.attributeOverrides?.A?.height).toBeCloseTo(2.5, 6);
    expect(back.attributeOverrides?.A?.widthFactor).toBeCloseTo(2, 6);
    expect(back.attributeOverrides?.A90?.height).toBeCloseTo(5, 6);
    expect(back.attributeOverrides?.A90?.widthFactor).toBeCloseTo(0.5, 6);
    expectFrame(byText(resolveInsertEntities(back, kept), 'AV')!, F(2.5, 2, 0));

    const exploded = { ...doc, entities: explodeEntity(ins, doc)! };
    const file = parseDxf(writeDxf(exploded), 'exploded.dxf');
    expectFrame(byText(file.entities, 'T0')!, F(2.5, 2, 0));
    expectFrame(byText(file.entities, 'T90')!, F(5, 0.5, 90));
    expectFrame(byText(file.entities, 'TW')!, F(2.414815, 1.656442, 0, 28.1868));
    expectFrame(byText(file.entities, 'M0')!, F(2.5, 2, 0));
  });

  it('DWG: exploded text and new ATTRIBs are saved with height 2.5 and width factor 2', async () => {
    const { doc, ins } = docWith('B', 100, 0, 2, 1, 0);
    const kept = (await parseDwg(writeDwgR2000(doc), 'kept.dwg')).doc;
    const back = kept.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(back.attributeOverrides?.A?.height).toBeCloseTo(2.5, 6);
    expect(back.attributeOverrides?.A?.widthFactor).toBeCloseTo(2, 6);
    expectFrame(byText(resolveInsertEntities(back, kept), 'AV')!, F(2.5, 2, 0));

    const exploded = { ...doc, entities: explodeEntity(ins, doc)! };
    const file = (await parseDwg(writeDwgR2000(exploded), 'exploded.dwg')).doc;
    expectFrame(byText(file.entities, 'T0')!, F(2.5, 2, 0));
    expectFrame(byText(file.entities, 'T90')!, F(5, 0.5, 90));
    expectFrame(byText(file.entities, 'M0')!, F(2.5, 2, 0));
  });
});
