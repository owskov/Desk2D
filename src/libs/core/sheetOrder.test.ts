import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadEntity } from '@core/index';
import { deserializeProject, serializeProject, exportDocumentToPdf, exportMultiLayoutPdf } from '@export/index';
import { createSheetSetProject, publishSheetSetToPdf, reorderSheetSetEntry } from '@export/sheetSetOps';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { parseDwg, writeDwgR2000 } from '../dwg/index';
import { evaluateFieldText, hasSpaceDependentField } from '../scripting/fieldsAndFormulas';
import * as sheets from './paperSheet';
import { copySheet, moveSheet } from './sheetOrder';

it('updates a localized automatic paper suffix and respects typed lookalikes', () => {
  expect(sheets.autoLayoutNameForPaper('Ark 3 (A3)', 'A4')).toBe('Ark 3 (A4)');
  expect(sheets.autoLayoutNameForPaper('Ark 3 (A3)', 'A4', false)).toBe('Ark 3 (A3)');
  expect(sheets.autoLayoutNameForPaper('Layout 3 (A3)', 'A4', false)).toBe('Layout 3 (A3)');
});

it('numbers an inserted field by the owning sheet, independent of the active space', () => {
  const d = createBlankDocument('Plan', 'mm');
  const expr = '%<\\AcVar SheetNumber>% af {{SheetCount}}';
  expect(evaluateFieldText(expr, d, undefined, { space: d.layouts[1] })).toBe('2 af 2');
  expect(hasSpaceDependentField(expr)).toBe(true);
  expect(evaluateFieldText(expr, d, undefined, { preserveSpaceFields: true })).toBe(expr);
});

it('copies only paper, with new identities, local references and shared model targets', () => {
  const d = createBlankDocument('Plan', 'mm');
  const base = makeBaseProps(d);
  const line = { ...base, id: 'm', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } } as const;
  d.entities = [line];
  const l = d.layouts[0];
  l.name = 'Plan';
  l.plotStyleName = 'Black';
  l.showTitleBlock = false;
  l.viewports = [{ id: 'v', x: 1, y: 2, width: 100, height: 75, camera: { x: 0, y: 0, zoom: 1 },
    scale: 50, locked: true, frozenLayers: ['Roof'] }];
  l.paperEntities = [
    { ...line, id: 'p', groupId: 'original' },
    { ...base, type: 'dimension', id: 'dim', dimType: 'linear', p1: line.p1, p2: line.p2, textPos: line.p2,
      assocRef1: { entityId: 'p', pointRole: 'p1' }, assocRef2: { entityId: 'm', pointRole: 'p2' } } as CadEntity,
  ];
  const copied = copySheet(d, l.id);
  const c = copied.layouts[1];
  expect(copied.activeSpace).toBe(c.id);
  expect(copied.entities).toBe(d.entities);
  expect(copied.layouts.map(s => s.name)).toEqual(['Plan', 'Plan (2)', d.layouts[1].name]);
  expect(c).toMatchObject({ plotStyleName: 'Black', showTitleBlock: false });
  expect(c.viewports![0]).toEqual({ ...l.viewports[0], id: expect.not.stringMatching(/^v$/) });
  expect(c.viewports![0].frozenLayers).not.toBe(l.viewports[0].frozenLayers);
  const [p, dim] = c.paperEntities!;
  expect(p.groupId).not.toBe('original');
  expect(p.id).not.toBe('p');
  expect(dim.id).not.toBe('dim');
  expect(dim).toMatchObject({ assocRef1: { entityId: p.id }, assocRef2: { entityId: 'm' } });
  expect(copySheet(copied, l.id).layouts[1].name).toBe('Plan (3)');
  expect(copySheet(copied, c.id).layouts[2].name).toBe('Plan (3)');
  expect(d.layouts).toHaveLength(2);
});

it('moves from one to ten sheets and keeps nonalphabetic order through F2D, DXF and R2000 DWG', async () => {
  let d = createBlankDocument('Plan', 'mm');
  d.layouts.length = 1;
  d.layouts[0].name = 'Roof';
  const id = d.layouts[0].id;
  expect(moveSheet(d, id, 1)).toBe(d);
  for (let i = 1; i < 10; i++) d = copySheet(d, id);
  const names = d.layouts.map(l => l.name);
  d = moveSheet(d, id, 9);
  expect(d.layouts.map(l => l.name)).toEqual([...names.slice(1), 'Roof']);
  expect(moveSheet(d, id, 0).layouts.map(l => l.name)).toEqual(names);
  for (const opened of [deserializeProject(serializeProject(d), d.name), parseDxf(writeDxf(d)),
    (await parseDwg(writeDwgR2000(d))).doc]) {
    expect(opened.layouts.map(l => l.name)).toEqual(d.layouts.map(l => l.name));
  }
});

it('keeps the optional sheet fraction, format and revision together across reorder and save', () => {
  const d = createBlankDocument('Plans', 'mm');
  const cover = d.layouts[0];
  d.layouts[1].name = 'Plan';
  cover.sheetFraction = true;
  cover.revision = 'B';
  expect(sheets.isPristineDefaultLayout({ ...cover, revision: '' })).toBe(false);
  const moved = moveSheet(d, cover.id, 1);
  const back = deserializeProject(serializeProject(moved), d.name);
  const values = sheets.titleBlockTexts(back, back.layouts[1], 1200, '').map(t => t.text);
  expect(values).toContain('SHEET 2/2');
  const set = createSheetSetProject('Plans', [{ fileName: 'Plans.f2d', doc: back }]);
  reorderSheetSetEntry(set, 1, 0);
  expect(new TextDecoder().decode(publishSheetSetToPdf(set))).toContain('SHEET 1/2');
  expect(values.some(v => v.startsWith('A3') && v.endsWith('B'))).toBe(true);
  expect(sheets.titleBlockTexts(back, back.layouts[0], 1200, '').map(t => t.text)).toContain('SHEET 1 of 2');
});

it('keeps the sheet position separate from page numbers and PDF bookmarks', () => {
  const d = createBlankDocument('Plans', 'mm');
  d.layouts[0].name = 'Roof';
  d.layouts[1].name = 'Base';
  const moved = moveSheet(d, d.layouts[0].id, 1);
  const bytes = (pdf: Uint8Array) => new TextDecoder('latin1').decode(pdf);
  const single = bytes(exportDocumentToPdf(moved, moved.layouts[1]));
  expect(single).toContain('SHEET 2 of 2');
  expect(single).toContain('Page 1/1');
  const all = bytes(exportMultiLayoutPdf(moved));
  expect(all.indexOf('SHEET 1 of 2')).toBeLessThan(all.indexOf('SHEET 2 of 2'));
  expect(all).toMatch(/\/Title\s*\(Base\)[\s\S]*\/Title\s*\(Roof\)/);
});

it('keeps typed names and own title block attributes independent after copying', async () => {
  const d = createBlankDocument('Plans', 'mm');
  const l = d.layouts[0];
  l.name = 'Ark 3 (A3)';
  l.autoName = false;
  l.showTitleBlock = false;
  l.paperEntities = [{ ...makeBaseProps(d), type: 'insert', blockName: 'Frame', position: { x: 0, y: 0 },
    scaleX: 1, scaleY: 1, rotation: 0, attributes: { CODE: 'A' } } as CadEntity];
  const c = copySheet(d, l.id).layouts[1];
  expect(c.name).toBe('Ark 3 (A3) (2)');
  const block = c.paperEntities![0];
  if (block.type !== 'insert') throw Error('missing block');
  block.attributes!.CODE = 'B';
  expect(l.paperEntities[0]).toMatchObject({ attributes: { CODE: 'A' } });
  l.paperEntities = [];
  for (const opened of [deserializeProject(serializeProject(d), d.name), parseDxf(writeDxf(d)),
    (await parseDwg(writeDwgR2000(d))).doc]) {
    expect(sheets.resizedSheetName(opened.layouts[0], 'A4', opened.layouts)).toBe(l.name);
  }
});

it('publishes an intentional copy even when the source has never been edited', () => {
  const d = createBlankDocument('Plans', 'mm');
  const copied = copySheet(d, d.layouts[0].id);
  expect(sheets.defaultPublishLayouts(copied.layouts)).toContain(copied.layouts[1]);
  const l = { ...d.layouts[0], name: 'Ark 3 (A3)' };
  expect(sheets.resizedSheetName(l, 'A4', [l, { ...d.layouts[1], name: 'Ark 3 (A4)' }])).toBe('Ark 4 (A4)');
});

it('gives a paper array a new identity and points its members at the copied path and source', () => {
  const d = createBlankDocument('Array', 'mm');
  const sheet = d.layouts[0];
  const b = makeBaseProps(d);
  const line = { ...b, type: 'line', p1: { x: 0, y: 1 }, p2: { x: 10, y: 1 } } as const;
  const arrayMeta = { arrayId: 'original', kind: 'path' as const, sourceIds: ['source'], pathEntityId: 'path' };
  sheet.paperEntities = [{ ...line, id: 'path' }, { ...line, id: 'source', arrayMeta }, { ...line, id: 'item', arrayMeta }];
  const [path, source, item] = copySheet(d, sheet.id).layouts[1].paperEntities!;
  expect(item.arrayMeta!.arrayId).not.toBe('original');
  expect(item.arrayMeta).toEqual({ ...source.arrayMeta, sourceIds: [source.id], pathEntityId: path.id });
  expect(arrayMeta.sourceIds).toEqual(['source']);
});

it('does not mistake near matches in older drawings for localized generators', () => {
  for (const name of ['Plan3 (A3)', 'plan 3 (A3)', 'Ark 3 (beslag)']) {
    expect(sheets.autoLayoutNameForPaper(name, 'A4')).toBe(name);
  }
});
