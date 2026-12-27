import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import { startCommand } from '../engine/commandRunner';
import { createSheetSetProject, parseSheetSet, serializeSheetSet } from '@export/sheetSetOps';
import { cjkCopy, hiddenPdfSources } from './PdfExportButton';
import { batchSelectionIsCurrent, batchSource, drawingTabLabels } from './batchSelection';
import { buildBatchPdfExport } from '@export/batchFileOps';

it('matches duplicate tab labels to their Batch positions without renaming either source', () => {
  const tabs = ['First.dwg', 'Part.dxf', 'part.dxf'].map((displayFileName, i) => ({ tabId: String(i), displayFileName }));
  expect(drawingTabLabels(tabs)).toEqual(['First.dwg', '2. Part.dxf', '3. part.dxf']);
  expect(drawingTabLabels([tabs[2], tabs[1]])).toEqual(['1. part.dxf', '2. Part.dxf']);
  expect(drawingTabLabels(tabs.slice(1, 2))).toEqual(['Part.dxf']);
  const withNumber = ['Part.dxf', 'part.dxf', '1. Part.dxf'].map(displayFileName => ({ displayFileName }));
  const labels = drawingTabLabels(withNumber);
  expect(new Set(labels.map(n => n.toLowerCase())).size).toBe(3);
  expect(labels[2]).toBe('1. Part.dxf');
  expect(tabs.map(t => t.tabId)).toEqual(['0', '1', '2']);
});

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
  it('refuses partial, duplicate or replaced selections even with identical names and ids', () => {
    const doc = drawing();
    const a = { tabId: 'a', doc, sourceFileName: 'part.f2d' };
    const b = { ...a, tabId: 'b' };
    const selection = [a, b].map(batchSource);
    expect(batchSelectionIsCurrent(selection, [b, a])).toBe(true);
    expect(batchSelectionIsCurrent(selection, [b])).toBe(false);
    expect(batchSelectionIsCurrent(selection, [a, { ...b, doc: { ...doc } }])).toBe(false);
    expect(batchSelectionIsCurrent(selection, [a, { ...b, sourceFileName: 'other.f2d' }])).toBe(false);
    expect(batchSelectionIsCurrent([selection[0], selection[0]], [a, b])).toBe(false);
    expect(batchSelectionIsCurrent([], [a, b])).toBe(false);
  });

  it.each(['merged', 'zip'] as const)('uses the same saved drawing for warnings and %s PDF in BEDIT', mode => {
    const doc = drawing();
    const savedDoc = run(doc, 'ISOLATEOBJECTS');
    const editor = run(doc, 'HIDEOBJECTS');
    const tabs = [
      { tabId: 'a', doc: editor, beditSession: { savedDoc } },
      { tabId: 'b', doc: editor },
      { tabId: 'c', doc },
    ];
    const selection = tabs.map(batchSource);
    expect(selection[0].doc).toBe(savedDoc);
    expect(batchSelectionIsCurrent(selection, tabs)).toBe(true);
    expect(batchSelectionIsCurrent(selection, [{ ...tabs[0], beditSession: undefined }, ...tabs.slice(1)])).toBe(false);
    const entries = selection.map(s => ({ ...s, fileName: 'part.f2d', sheetNumber: '' }));
    expect(hiddenPdfSources(entries).map(w => w.hidden)).toEqual([10, 1]);
    expect(hiddenPdfSources([entries[0], { ...entries[0], tabId: 'copy' }])).toHaveLength(2);
    expect(hiddenPdfSources(entries.slice(2))).toEqual([]);
    const pdf = buildBatchPdfExport(selection, mode, {
      paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: false,
      includeLayers: true, pdfA: false, useDocLayoutSettings: true, includeAllLayouts: true,
    });
    expect(pdf.count).toBe(3 * doc.layouts.length);
  });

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

describe('message about Chinese, Japanese and Korean characters', () => {
  it('has every text in all 13 languages', () => {
    expect(Object.keys(cjkCopy).sort()).toEqual(['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh']);
    for (const row of Object.values(cjkCopy)) {
      expect(row).toHaveLength(6);
      for (const text of row) expect(text.trim().length).toBeGreaterThan(0);
    }
  });

  it('uses the same form of address as the rest of the app: Brazilian Portuguese and informal Dutch', () => {
    const nl = cjkCopy.nl.join(' ');
    expect(nl).not.toMatch(/(^|[^\p{L}])(u|uw|U|Uw)(?![\p{L}])/u);
    const pt = cjkCopy.pt.join(' ');
    // European Portuguese forms: enclitic pronouns, "a + infinitive" progressive, "em falta", "ficheiro"/"ecrã".
    expect(pt).not.toMatch(/\p{L}-(os|as|o|a|lo|la|los|las)\b|\bA verificar\b|\bEm falta\b|continuam a poder|\bficheiros?\b|\becrã\b/u);
  });
});
