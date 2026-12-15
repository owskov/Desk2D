import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { serializeProject } from './projectIO';
import { consistentDrawing, openedDxfVersion, verifyDrawingSave } from './verifyDrawingSave';

function drawing() {
  const d = createBlankDocument();
  d.entities = [
    { ...makeBaseProps(d), type: 'line', id: 'l', p1: {x: 0, y: 1}, p2: {x: 12, y: 14} },
    { ...makeBaseProps(d), type: 'circle', id: 'c', center: {x: 1, y: 2}, radius: 5 },
  ];
  return d;
}

it.each(['AC1015', 'AC1024', 'AC1032'] as const)('checks a %s DXF by reading the actual emitted bytes', async version => {
  const d = drawing();
  const data = new Blob([writeDxf(d, {version})]);
  expect(openedDxfVersion(await data.arrayBuffer())).toBe(version);
  expect(await verifyDrawingSave(d, data, 'test.dxf')).toBe(true);
  expect(await verifyDrawingSave(d, data.slice(0, -6), 'test.dxf')).toBe(false);
  d.entities.pop();
  expect(await verifyDrawingSave(d, data, 'test.dxf')).toBe(false);
});

it('does not silently downgrade an unsupported DXF version or replace a binary DXF', async () => {
  for (const header of ['AutoCAD Binary DXF', '$ACADVER\n1\nAC1027', '']) {
    expect(openedDxfVersion(await new Blob([header]).arrayBuffer())).toBeUndefined();
  }
});

it('checks reopened DWG and F2D drawings', async () => {
  const d = drawing();
  const {bytes} = serializeDrawingDwg(d);
  const loaded = await parseDwg(bytes, 'part.dwg');
  expect(await verifyDrawingSave(loaded.doc, new Blob([serializeDrawingDwg(loaded.doc).bytes as BlobPart]), 'part.dwg')).toBe(true);
  expect(await verifyDrawingSave(d, new Blob([serializeProject(d)]), 'part.f2d')).toBe(true);
  expect(await verifyDrawingSave(d, new Blob(['{']), 'part.f2d')).toBe(false);
});

it('checks geometry, non-empty paper layouts and block definitions even if entity counts match', () => {
  const d = drawing();
  const changed = structuredClone(d);
  const circle = changed.entities[1];
  if (circle.type === 'circle') circle.radius += 1;
  expect(consistentDrawing(d, changed)).toBe(false);
  const missing = structuredClone(d);
  d.blocks.Part = {name: 'Part', entities: [d.entities[1]], basePoint: {x: 0, y: 0}};
  expect(consistentDrawing(d, missing)).toBe(false);
  delete d.blocks.Part;
  d.layouts = [{...d.layouts[0], name: 'Paper', paperEntities: [d.entities[0]]}];
  expect(consistentDrawing(d, missing)).toBe(false);
});
