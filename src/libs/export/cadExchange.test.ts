import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type XrefEntity } from '@core/index';
import { boundXrefChild, importedFont, originalFont } from '@core/cadExchange';
import { writeDxf, parseDxf } from '@dxf/index';
import { summarizeDxfExportSimplifications } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';

it('retains the original CAD font basename until the typeface changes', async () => {
  const doc = createBlankDocument();
  const base = doc.textStyles![0];
  const face = { ...base, name: 'Site', ...importedFont('fonts\\office/site.shx', '', base) };
  doc.textStyles!.push(face);
  const dxf = writeDxf(doc);
  expect(dxf).toContain('\n3\nsite.shx\n');
  expect(dxf).not.toContain('office/');
  expect(parseDxf(dxf).textStyles?.find(t => t.name === 'Site')?.sourceFont?.file).toBe('site.shx');
  const dwg = await parseDwg(serializeDrawingDwg(doc).bytes, 'style.dwg');
  expect(dwg.doc.textStyles?.find(t => t.name === 'Site')?.sourceFont?.file).toBe('site.shx');
  expect(originalFont({ ...face, bold: !face.bold })).toBeUndefined();
  expect(importedFont('bad\n0\nx.ttf', '', face)).toEqual({});
  expect(importedFont('fonts/script.cmd', '', face)).toEqual({});
});

it('binds visible XREF overrides in both formats without changing the source', async () => {
  const doc = createBlankDocument();
  const ref: XrefEntity = { ...makeBaseProps(doc), id: 'ref', type: 'xref', name: 'Link', fileName: 'Link.dxf',
    position: { x: 10, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
    layerOverrides: { '0': { color: '#ff0000', lineweight: 0.5 }, Private: { visible: false } },
    entities: ['0', 'Private'].map(layer => ({ ...makeBaseProps(doc), layer, id: layer, type: 'line',
      p1: { x: 0, y: 0 }, p2: { x: 10, y: 10 } })),
  };
  doc.entities = [ref, { ...ref, id: 'other', loaded: false }];
  expect(boundXrefChild(ref, { ...ref.entities[0], color: '#008800' })?.color).toBe('#008800');
  // A drawing saved as DXF keeps both as XREFs, as DWG does (dxf-xref-tab-01).
  expect(summarizeDxfExportSimplifications(doc, 'da')).toContain('XREFs saved as blocks (2)');
  expect(parseDxf(writeDxf(doc, { xrefsAsBlocks: true })).entities).toMatchObject([
    { type: 'xref', name: 'Link', loaded: true, layerOverrides: ref.layerOverrides, position: { x: 10, y: 0 } },
    { type: 'xref', name: 'Link', loaded: false },
  ]);
  // A file for machines binds the visible XREF as loose objects with its layer settings, as before.
  for (const result of [parseDxf(writeDxf(doc))]) {
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({ type: 'line', p1: { x: 10, y: 0 }, lineweight: 0.5 });
    expect(result.entities[0].color).not.toBe('BYLAYER');
  }
  // DWG keeps both as XREFs with their layer settings (dwg-xref-tab-01); the settings are on the XREF's own layers.
  const dwg = serializeDrawingDwg(doc);
  expect(dwg.notices).toContain('XREFs saved as blocks (2)');
  const back = (await parseDwg(dwg.bytes, 'bound.dwg')).doc;
  expect(back.entities).toMatchObject([
    { type: 'xref', name: 'Link', loaded: true, layerOverrides: ref.layerOverrides, position: { x: 10, y: 0 } },
    { type: 'xref', name: 'Link', loaded: false },
  ]);
  expect((back.entities[0] as XrefEntity).entities.map(e => [e.layer, e.color])).toEqual([['0', 'BYLAYER'], ['Private', 'BYLAYER']]);
  expect(ref.entities[0].color).toBe('BYLAYER');
});

it('identifies both sheets after stripping private comments, including native viewport settings', () => {
  const doc = createBlankDocument();
  const line = { ...makeBaseProps(doc), type: 'line' as const, id: 'a', p1: { x: 0, y: 0 }, p2: { x: 40, y: 50 } };
  doc.entities = [line];
  doc.layouts = ['Detail', 'Plan'].map((name, i) => ({ ...doc.layouts[0], id: name, name,
    paperEntities: [{ ...line, id: name, p2: { x: 30 + i, y: 15 } }],
    viewports: [{ id: 'vp' + i, x: 2, y: 3, width: 90, height: 45, locked: true,
      scale: 5, camera: { x: 12, y: 17, zoom: 1 }, frozenLayers: [], layerOverrides: { '0': { visible: false } } }],
  }));
  doc.activeSpace = 'Plan';
  const text = writeDxf(doc).replace(/^999\n[^\n]*\n/gm, '');
  const reopened = parseDxf(text);
  for (const [i, name] of ['Detail', 'Plan'].entries()) {
    expect(text).toContain('\n3\n' + name + '\n');
    const sheet = reopened.layouts.find(l => l.name === name);
    expect(sheet?.paperEntities?.[0]).toMatchObject({ p2: { x: 30 + i, y: 15 } });
    expect(sheet?.viewports?.[0]).toMatchObject({ locked: true, frozenLayers: ['0'], camera: { x: 12, y: 17 } });
  }
});
