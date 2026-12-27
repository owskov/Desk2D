import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToSvg } from '@export/svgExporter';
import { expandPartsWithHoles } from './camOps';
import { buildSheetLocalExportDocument, extractNestableParts, nestDrawingScope, nestParts2D } from './nestingEngine';
import { nestLeftOutList } from './nestSheetFiles';

const opts = { attachMarkings: true, excludeNonCuttingLayers: true, undecidedLayers: 'mark' as const };
function drawing() {
  const doc = createBlankDocument('Plate', 'mm');
  const base = (id: string, layer = '0') => ({ ...makeBaseProps(doc), id, layer });
  const rect = (id: string, x: number, y: number, w: number, h: number): CadEntity =>
    ({ ...base(id), type: 'polyline', closed: true, vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
  const circle = (id: string, x: number, y: number): CadEntity =>
    ({ ...base(id), type: 'circle', center: { x, y }, radius: 5 });
  for (const name of ['ENGRAVE', 'BEND', 'CUSTOM']) doc.layers.push({ ...doc.layers[0], name });
  doc.entities = [rect('plate', 0, 0, 320, 180), rect('other', 400, 0, 200, 100),
    ...Array.from({ length: 6 }, (_, i) => circle('hole' + i, 35 + 50 * i, 30)),
    { ...base('name', 'ENGRAVE'), type: 'text', text: 'PL-42', height: 8, rotation: 0, position: { x: 20, y: 120 } } as CadEntity,
    { ...base('bend', 'BEND'), type: 'line', p1: { x: 10, y: 80 }, p2: { x: 300, y: 80 } },
    { ...base('custom', 'CUSTOM'), type: 'line', p1: { x: 10, y: 92 }, p2: { x: 50, y: 92 } }];
  return { doc, rect, circle };
}

it('keeps CAM holes, bend and engraving with the selected outline in each saved sheet', async () => {
  const { doc } = drawing();
  const { ids } = nestDrawingScope(doc, ['plate'], null, opts);
  const options = { ...opts, layerChoices: { CUSTOM: 'mark' as const }, sheetWidth: 350, sheetHeight: 200,
    spacing: 2, quantities: { plate: 2 }, allowedRotationsDeg: [0] };
  const result = nestParts2D(doc, ids, options);
  expect(result.extractedParts).toHaveLength(1);
  const part = result.extractedParts[0];
  expect(part.holes).toHaveLength(6);
  expect(new Set(part.holes.map(h => h.id))).toEqual(new Set(expandPartsWithHoles(doc, ['plate']).filter(id => id !== 'plate')));
  expect(result.sheets).toHaveLength(2);
  const reopened = deserializeProject(serializeProject(result.doc));
  const copy = reopened.entities.find(e => e.nestCopy?.role === 'part' && e.type === 'polyline')!;
  const again = nestDrawingScope(reopened, [copy.id], null, options);
  expect(extractNestableParts(reopened, again.ids, options).parts.map(p => p.holes.length)).toEqual([6]);
  for (const sheet of [0, 1]) {
    const file = buildSheetLocalExportDocument(doc, result, sheet)!.exportDoc;
    for (const saved of [parseDxf(writeDxf(file)), (await parseDwg(writeDwgR2000(file))).doc]) {
      expect(saved.entities.filter(e => e.type === 'circle')).toHaveLength(6);
      expect(saved.entities.some(e => e.type === 'text' && e.text === 'PL-42')).toBe(true);
      for (const layer of ['BEND', 'CUSTOM']) expect(saved.entities.some(e => e.type === 'line' && e.layer === layer)).toBe(true);
    }
    const svg = exportDocumentToSvg(file);
    expect(svg.match(/<circle\b/g)).toHaveLength(6);
    expect(svg).toContain('PL-42');
    expect(svg).toContain('layer-BEND');
  }
});

it('names excluded circles separately from open lines', () => {
  const { doc } = drawing();
  const result = nestParts2D(doc, ['plate'], { ...opts, sheetWidth: 600, sheetHeight: 400, spacing: 2 });
  expect(nestLeftOutList(result.leftOut, 'en')).toContain('circles on layer 0: 6');
});

it('keeps islands as separate parts, excludes stock, and never turns a selected hole into a disc', () => {
  const { doc, rect, circle } = drawing();
  doc.entities.push(rect('window', 160, 100, 150, 70), rect('island', 180, 110, 110, 50), circle('inner', 200, 125));
  const scoped = (sel: string[]) => {
    const { ids } = nestDrawingScope(doc, sel, null, opts);
    return extractNestableParts(doc, ids, opts).parts.map(p => [p.id, p.holes.length]);
  };
  expect(scoped(['plate'])).toEqual([['plate', 7], ['island', 1]]);
  expect(scoped(['island'])).toEqual([['island', 1]]);
  expect(scoped(['hole0', 'hole1'])).toEqual([]);
  expect(nestDrawingScope(doc, ['hole0'], null, opts).skippedHoles).toBe(true);
  expect(scoped(['other', 'inner'])).toEqual([['other', 0]]);
  const stock = new Set(['other', 'hole0']);
  const scope = nestDrawingScope(doc, ['plate', 'other'], stock, opts);
  expect(scope.ids.some(id => stock.has(id))).toBe(false);
  expect(nestDrawingScope(doc, ['other'], stock, opts).ids).toEqual([]);
  expect(nestDrawingScope(doc, ['hole0'], null, { ...opts, groupHoles: false }).ids).toEqual(['hole0']);
});

it('respects layer choices and keeps a crossing outline out even if its centre is inside', () => {
  const { doc, rect } = drawing();
  doc.entities.push(rect('crossing', 300, 10, 30, 70), { ...rect('badge', 230, 120, 45, 28), layer: 'CUSTOM' });
  const { ids } = nestDrawingScope(doc, ['plate'], null, opts);
  expect(ids).not.toContain('crossing');
  const cut = extractNestableParts(doc, ids, { ...opts, layerChoices: { CUSTOM: 'cut' } });
  expect(cut.parts[0].holes).toHaveLength(7);
  const mark = extractNestableParts(doc, ids, { ...opts, layerChoices: { CUSTOM: 'mark' } });
  expect(mark.parts[0].holes).toHaveLength(6);
  expect(mark.parts[0].markingEntities?.filter(e => e.layer === 'CUSTOM')).toHaveLength(2);
});
