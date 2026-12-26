import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  resolveEntityLineweight,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type LayoutConfig,
} from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { explodeInsertOneLevel, resolveInsertEntities } from './entityOps';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { exportDocumentToSvg } from '../export/svgExporter';
import { deserializeProject, serializeProject } from '../export/projectIO';

// stregtykkelse-byblock-01: an object in a block with lineweight ByBlock takes the lineweight of the block copy, as
// it does for colour and linetype. Before, DXF (-2) and DWG (30) ByBlock and Default were read as ByLayer, so a copy
// at 0.50 mm was drawn and plotted with its layer's 0.25 mm, and the writers could only write ByLayer.

const BYLAYER = -1;
const BYBLOCK = -2;
const DEFAULT = -3;
const base = { color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1 } as const;
const line = (id: string, layer: string, lineweight: number, y = 0): CadEntity =>
  ({ ...base, id, layer, lineweight, type: 'line', p1: { x: 0, y }, p2: { x: 1000, y } }) as CadEntity;
const arc = (id: string, lineweight: number): CadEntity =>
  ({ ...base, id, layer: '0', lineweight, type: 'arc', center: { x: 0, y: 0 }, radius: 900, startAngle: 0, endAngle: Math.PI / 2 }) as CadEntity;
const polyline = (id: string, lineweight: number): CadEntity =>
  ({ ...base, id, layer: '0', lineweight, type: 'polyline', closed: false, vertices: [{ x: 0, y: 100 }, { x: 500, y: 300 }, { x: 1000, y: 100 }] }) as CadEntity;
const insert = (id: string, blockName: string, layer: string, lineweight: number, extra: Partial<InsertEntity> = {}): InsertEntity =>
  ({ ...base, id, layer, lineweight, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, ...extra }) as InsertEntity;

/** The AutoCAD test drawing in miniature: K (all ByBlock), M (ByLayer, ByBlock, Default, 0.35), INNER in OUTER. */
function drawing(): CadDocument {
  const d = createBlankDocument('lw-byblock', 'mm');
  d.entities = [];
  d.layers.push({ ...d.layers[0], name: 'TYND', lineweight: 0.25 }, { ...d.layers[0], name: 'TYK', lineweight: 0.7 });
  d.blocks.K = { name: 'K', basePoint: { x: 0, y: 0 }, entities: [line('kl', '0', BYBLOCK), arc('ka', BYBLOCK), polyline('kp', BYBLOCK)] };
  d.blocks.M = {
    name: 'M', basePoint: { x: 0, y: 0 },
    entities: [line('m1', 'TYK', BYLAYER, 0), line('m2', 'TYK', BYBLOCK, 100), line('m3', 'TYK', DEFAULT, 200), line('m4', 'TYK', 0.35, 300)],
  };
  d.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [arc('ia', BYBLOCK)] };
  d.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [insert('oi', 'INNER', '0', BYBLOCK), line('ol', '0', BYBLOCK)] };
  d.entities = [
    insert('k1', 'K', 'TYND', 0.5),
    insert('k2', 'K', 'TYK', BYLAYER, { position: { x: 2000, y: 0 } }),
    insert('k3', 'K', 'TYK', DEFAULT, { position: { x: 4000, y: 0 } }),
    insert('m', 'M', 'TYND', 0.5, { position: { x: 6000, y: 0 } }),
    insert('o1', 'OUTER', 'TYND', 1, { position: { x: 0, y: 2000 } }),
    insert('o2', 'OUTER', 'TYK', BYLAYER, { position: { x: 2000, y: 2000 }, scaleX: -1 }),
    line('t1', 'TYK', BYBLOCK, -1000),
    line('t2', 'TYK', DEFAULT, -1100),
    line('t3', 'TYK', BYLAYER, -1200),
  ];
  return d;
}

/** What each copy draws with (mm): its resolved objects, or the object itself. */
const shown = (d: CadDocument) =>
  d.entities.map((e) =>
    e.type === 'insert' ? resolveInsertEntities(e, d).map((c) => resolveEntityLineweight(c, d)) : resolveEntityLineweight(e, d));
const expectedShown = [[0.5, 0.5, 0.5], [0.7, 0.7, 0.7], [0.25, 0.25, 0.25], [0.7, 0.5, 0.25, 0.35], [1, 1], [0.7, 0.7], 0.25, 0.25, 0.7];
/** What is stored, block by block and in the model. */
const stored = (d: CadDocument) => ({
  K: d.blocks.K?.entities.map((e) => e.lineweight),
  M: d.blocks.M?.entities.map((e) => e.lineweight),
  INNER: d.blocks.INNER?.entities.map((e) => e.lineweight),
  OUTER: d.blocks.OUTER?.entities.map((e) => e.lineweight),
  model: d.entities.map((e) => e.lineweight),
});
const expectedStored = {
  K: [BYBLOCK, BYBLOCK, BYBLOCK],
  M: [BYLAYER, BYBLOCK, DEFAULT, 0.35],
  INNER: [BYBLOCK],
  OUTER: [BYBLOCK, BYBLOCK],
  model: [0.5, BYLAYER, DEFAULT, 0.5, 1, BYLAYER, BYBLOCK, DEFAULT, BYLAYER],
};

describe('lineweight ByBlock and Default', () => {
  it('is drawn with the copy, also block in block and a ByLayer copy; outside a block like Default', () => {
    const d = drawing();
    expect(shown(d)).toEqual(expectedShown);
    // Never a negative width, whatever the value.
    for (const lw of [BYLAYER, BYBLOCK, DEFAULT, -7, Number.NaN]) {
      expect(resolveEntityLineweight({ layer: 'TYK', lineweight: lw }, d)).toBeGreaterThanOrEqual(0);
    }
  });

  it('DXF keeps ByBlock and Default through three saves and opens', () => {
    let d = drawing();
    for (let i = 0; i < 3; i++) {
      const dxf = writeDxf(d);
      d = parseDxf(dxf, 'again.dxf');
      expect(stored(d)).toEqual(expectedStored);
      expect(shown(d)).toEqual(expectedShown);
    }
    const dxf = writeDxf(d);
    expect(dxf).toMatch(/\n370\n-2\n/);
    expect(dxf).toMatch(/\n370\n-3\n/);
  });

  it('DWG keeps ByBlock (30) and Default (31) through three saves and opens', async () => {
    let d = drawing();
    for (let i = 0; i < 3; i++) {
      d = (await parseDwg(writeDwgR2000(d), 'again.dwg')).doc;
      expect(stored(d)).toEqual(expectedStored);
      expect(shown(d)).toEqual(expectedShown);
    }
  });

  it('reads 370 on an old-style POLYLINE too; a missing or unknown 370 is ByLayer', () => {
    const poly = (lw: string) => [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'POLYLINE', '8', '0', ...(lw ? ['370', lw] : []), '66', '1', '10', '0', '20', '0', '30', '0', '70', '0',
      '0', 'VERTEX', '8', '0', '10', '0', '20', '0', '30', '0',
      '0', 'VERTEX', '8', '0', '10', '10', '20', '0', '30', '0',
      '0', 'SEQEND', '8', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    expect(parseDxf(poly('-2'), 'p.dxf').entities.map((e) => e.lineweight)).toEqual([BYBLOCK]);
    expect(parseDxf(poly('50'), 'p.dxf').entities.map((e) => e.lineweight)).toEqual([0.5]);
    expect(parseDxf(poly(''), 'p.dxf').entities.map((e) => e.lineweight)).toEqual([BYLAYER]);
    expect(parseDxf(poly('-4'), 'p.dxf').entities.map((e) => e.lineweight)).toEqual([BYLAYER]);
  });

  it('EXPLODE gives each object the lineweight it was drawn with', () => {
    const d = drawing();
    const ex = (id: string) => explodeInsertOneLevel(d.entities.find((e) => e.id === id) as InsertEntity, d).entities;
    expect(ex('k1').map((e) => e.lineweight)).toEqual([0.5, 0.5, 0.5]);
    expect(ex('k2').map((e) => e.lineweight)).toEqual([0.7, 0.7, 0.7]);
    expect(ex('m').map((e) => e.lineweight)).toEqual([BYLAYER, 0.5, DEFAULT, 0.35]);
    // The nested INNER stays a block with the copy's lineweight, so exploding it again keeps 1.00 mm.
    const outer = ex('o1');
    expect(outer.map((e) => e.lineweight)).toEqual([1, 1]);
    const inner = outer.find((e) => e.type === 'insert') as InsertEntity;
    expect(explodeInsertOneLevel(inner, d).entities.map((e) => e.lineweight)).toEqual([1]);
  });

  it('PDF and SVG plot the copy\'s width', () => {
    const d = drawing();
    const one = (entities: CadEntity[]) => ({ ...d, entities });
    const layout: LayoutConfig = {
      ...d.layouts[0], paperSize: 'A1', orientation: 'landscape', scale: 10, viewports: [], paperEntities: [],
      showTitleBlock: false, monochrome: false, autoDarkenLightColors: false,
    } as LayoutConfig;
    const pdfWidths = (doc: CadDocument) => {
      const raw = new TextDecoder('latin1').decode(exportDocumentToPdf({ ...doc, layouts: [layout] }, layout));
      return [...new Set([...raw.matchAll(/(\d+(?:\.\d+)?) w\b/g)].map((m) => Number(m[1])))];
    };
    // Widths the page has of its own (frame), without any object.
    const page = new Set(pdfWidths(one([])));
    const objectWidths = (doc: CadDocument) => pdfWidths(doc).filter((w) => !page.has(w));
    const PT = 72 / 25.4;
    const pt = (mm: number) => expect.closeTo(mm * PT, 2);
    const k1 = d.entities[0];
    expect(objectWidths(one([k1]))).toEqual([pt(0.5)]);
    expect(objectWidths(one([d.entities[1]]))).toEqual([pt(0.7)]);
    expect(objectWidths(one([d.entities[4]]))).toEqual([pt(1)]);
    expect(objectWidths(one([d.entities[6]]))).toEqual([pt(0.25)]);
    const svgWidths = (doc: CadDocument) =>
      [...new Set([...exportDocumentToSvg(doc).matchAll(/stroke-width="([\d.]+)"/g)].map((m) => Number(m[1])))];
    // The SVG scales every stroke alike, so compare the copy at 0.50 mm with the same block on a 0.25 mm layer.
    const [k050] = svgWidths(one([k1]));
    const [k025] = svgWidths(one([{ ...k1, lineweight: BYLAYER }]));
    expect(k050 / k025).toBeCloseTo(2, 2);
  });

  it('an F2D project keeps ByBlock and Default', () => {
    const back = deserializeProject(serializeProject(drawing()));
    expect(stored(back)).toEqual(expectedStored);
    expect(shown(back)).toEqual(expectedShown);
  });
});
