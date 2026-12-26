import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type InsertEntity } from '@core/index';
import { resolveSnap } from '@core/snap';
import { tradeSymbols, weldBlock, weldNames } from '@core/tradeSymbols';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToPdf } from './pdfExporter';
import { computeCommandPreview, createPlaceBlockCommandState, handleCommandPoint } from '../../engine/commandRunner';

function sheet() {
  let doc = createBlankDocument('Symbols', 'mm');
  const blocks = [
    ...tradeSymbols.filter(s => !s.id.startsWith('WELD-')).map(s => s.block),
    ...(Object.keys(weldNames) as (keyof typeof weldNames)[]).flatMap(id =>
      [false, true].flatMap(both => [false, true].map(ring => weldBlock(id, both, ring)))),
  ];
  for (const [i, block] of blocks.entries()) {
    const position = { x: 60 * (i % 6), y: 60 * Math.floor(i / 6) };
    const guide = { ...makeBaseProps(doc), type: 'line' as const, p1: position, p2: { x: position.x - 6, y: position.y } };
    const snap = resolveSnap({ x: position.x + 0.1, y: position.y + 0.1 }, { ...doc, entities: [guide] }, 10);
    expect(snap.point).toEqual(position);
    const values = Object.fromEntries((block.attDefs ?? []).map(f => [f.tag, f.tag.startsWith('LENGTH') ? '60' : f.prompt + '4']));
    const state = createPlaceBlockCommandState(block.name, 1, 1, 90, block, { ask: false, values });
    const preview = computeCommandPreview(state, snap.point, doc);
    expect(preview.entities[0]).toMatchObject({ type: 'insert', blockName: block.name, position, rotation: Math.PI / 2 });
    doc = handleCommandPoint(state, snap.point, doc, 1).docPatch!(doc);
  }
  return doc;
}

const formats = {
  F2D: (doc: CadDocument) => deserializeProject(serializeProject(doc)),
  DXF: (doc: CadDocument) => parseDxf(writeDxf(doc), 'Symbols.dxf'),
  DWG: async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'Symbols.dwg')).doc,
};

for (const [format, reopen] of Object.entries(formats)) {
  it('keeps snapped, rotated symbols, their geometry and weld values in ' + format, async () => {
    const doc = sheet();
    const result = await reopen(doc);
    expect(result.entities.filter(e => e.type === 'insert')).toHaveLength(36);
    for (const copy of doc.entities as InsertEntity[]) {
      const match = result.entities.find(e => e.type === 'insert' && e.blockName === copy.blockName) as InsertEntity;
      expect(match, copy.blockName).toBeDefined();
      expect(match.position).toEqual(copy.position);
      expect(match.rotation).toBeCloseTo(copy.rotation);
      expect(result.blocks[copy.blockName].entities.length).toEqual(doc.blocks[copy.blockName].entities.length);
      if (copy.blockName.startsWith('WELD-')) expect(match.attributes).toEqual(copy.attributes);
    }
  });
}

it('plots the weld dimensions with the symbols', () => {
  const doc = sheet();
  const pdf = exportDocumentToPdf(doc, { ...doc.layouts[0], paperSize: 'A2', scale: 1, showTitleBlock: false });
  const commands = new TextDecoder().decode(pdf);
  expect(commands).toContain('(a4)');
  expect(commands).toContain('(s4)');
  expect(commands).toContain('(60)');
});
