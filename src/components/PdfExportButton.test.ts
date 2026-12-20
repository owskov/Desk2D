import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import { startCommand } from '../engine/commandRunner';
import { createSheetSetProject, parseSheetSet, serializeSheetSet } from '@export/sheetSetOps';
import { hiddenPdfSources } from './PdfExportButton';

function drawing(): CadDocument {
  const doc = createBlankDocument('Part');
  doc.entities = Array.from({ length: 11 }, (_, i) => ({
    id: String(i), type: 'line', p1: { x: 0, y: i }, p2: { x: 100, y: i },
    layer: doc.layers[i % 3].name, color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1,
  }));
  doc.layouts.forEach((layout, i) => { layout.title = `Sheet ${i + 1}`; });
  return doc;
}

function run(doc: CadDocument, command: string, id = '0') {
  return startCommand(command, doc, new Set([id])).docPatch!(doc);
}

describe('PDF visibility warning', () => {
  it('distinguishes hidden objects from off, frozen and non-printing layers', () => {
    const doc = drawing();
    doc.layers[0].visible = false;
    doc.layers[1].frozen = true;
    doc.layers[2].printable = false;
    expect(hiddenPdfSources(doc)).toEqual([]);
    const isolated = run(doc, 'ISOLATEOBJECTS');
    expect(hiddenPdfSources(isolated)).toEqual([{ name: 'Part', hidden: 10, sheets: [] }]);
    expect(hiddenPdfSources(run(doc, 'HIDEOBJECTS'))[0].hidden).toBe(1);
    expect(hiddenPdfSources(run(isolated, 'UNISOLATEOBJECTS'))).toEqual([]);
    expect(hiddenPdfSources(null)).toEqual([]);
    expect(hiddenPdfSources([])).toEqual([]);
  });

  it('counts each source once across sheets before and after reopening a set', () => {
    const sameName = [run(drawing(), 'ISOLATEOBJECTS'), run(drawing(), 'HIDEOBJECTS'), drawing()];
    const set = createSheetSetProject('Assembly', sameName.map(doc => ({ fileName: 'Part.f2d', doc })));
    expect(set.sheets).toHaveLength(6);
    const saved = serializeSheetSet(set);
    const reopened = parseSheetSet(saved);
    expect(reopened.sheets[0].doc).not.toBe(reopened.sheets[1].doc);
    for (const { sheets } of [set, reopened]) {
      expect(hiddenPdfSources(sheets)).toEqual([
        { name: 'Part.f2d', hidden: 10, sheets: sheets.slice(0, 2).map(s => s.sheetNumber) },
        { name: 'Part.f2d', hidden: 1, sheets: sheets.slice(2, 4).map(s => s.sheetNumber) },
      ]);
    }
    expect(serializeSheetSet(set)).toBe(saved);
  });

  it('keeps different snapshots with identical names, ids and counts separate', () => {
    const doc = drawing();
    const a = run(doc, 'HIDEOBJECTS', '0');
    const b = run(doc, 'HIDEOBJECTS', '1');
    const sheets = [a, b, a].map((source, i) => ({ doc: source, sheetNumber: String(i), fileName: 'Part.f2d' }));
    expect(hiddenPdfSources(sheets).map(row => row.sheets)).toEqual([['0', '2'], ['1']]);
    expect(hiddenPdfSources(sheets.slice(1, 2))).toEqual([{ name: 'Part.f2d', hidden: 1, sheets: ['1'] }]);
  });
});
