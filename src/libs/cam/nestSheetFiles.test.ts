import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildSheetLocalExportDocument, nestParts2D } from './nestingEngine';
import { inspectNestExport, nestAppliedSummary, nestSheetsExportedLog } from './nestExport';
import {
  nestExportButtonLabel,
  nestExportFiles,
  nestExportScopeNote,
  nestSheetFilesMessage,
  normalizeNestExportScope,
  parseNestExportScope,
} from './nestSheetFiles';

// The case of UX finding K2 (nesting-alle-plader-01): 4 + 4 + 4 parts on 1000 × 500 give 11 on sheet 1 and 1 on sheet 2.
function k2Fixture(extra?: (doc: CadDocument) => CadEntity[]) {
  const doc = createBlankDocument('k2', 'mm');
  const base = () => ({ ...makeBaseProps(doc), id: createId(), layer: '0' });
  const rect = (x: number, y: number, w: number, h: number) =>
    ({ ...base(), type: 'polyline', closed: true, vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }) as CadEntity;
  const circle = (x: number, y: number, r: number) => ({ ...base(), type: 'circle', center: { x, y }, radius: r }) as CadEntity;
  const a = rect(0, 0, 300, 200);
  const b = rect(0, 400, 200, 150);
  const c = circle(600, 100, 60);
  const text = { ...base(), type: 'text', position: { x: 20, y: 20 }, text: 'K-042', height: 10, rotation: 0 } as CadEntity;
  const bend = { ...base(), layer: 'BEND', type: 'line', p1: { x: 100, y: 400 }, p2: { x: 100, y: 550 } } as CadEntity;
  doc.entities.push(a, circle(150, 100, 20), text, b, bend, c, ...(extra?.(doc) ?? []));
  const quantities: Record<string, number> = { [a.id]: 4, [b.id]: 4, [c.id]: 4 };
  return { doc, a, b, c, quantities };
}

const nest = (doc: CadDocument, ids: string[], quantities: Record<string, number>) =>
  nestParts2D(doc, ids, { sheetWidth: 1000, sheetHeight: 500, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90], quantities, drawSheetLabels: true });

/** Closed contours of a written DXF, read back with the DXF parser: outlines, holes and outer size. */
function readBack(dxf: string) {
  const doc = parseDxf(dxf);
  const boxes = doc.entities.flatMap((e) => {
    if (e.type === 'circle') return [{ minX: e.center.x - e.radius, maxX: e.center.x + e.radius, minY: e.center.y - e.radius, maxY: e.center.y + e.radius }];
    if (e.type === 'polyline' && e.closed) {
      const xs = e.vertices.map((v) => v.x);
      const ys = e.vertices.map((v) => v.y);
      return [{ minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }];
    }
    return [];
  });
  const inside = (p: (typeof boxes)[number], q: (typeof boxes)[number]) =>
    p !== q && p.minX >= q.minX - 1e-6 && p.maxX <= q.maxX + 1e-6 && p.minY >= q.minY - 1e-6 && p.maxY <= q.maxY + 1e-6;
  const holes = boxes.filter((p) => boxes.some((q) => inside(p, q))).length;
  return {
    outlines: boxes.length - holes,
    holes,
    texts: doc.entities.filter((e) => e.type === 'text' || e.type === 'mtext').length,
    box: {
      minX: Math.min(...boxes.map((b) => b.minX)),
      minY: Math.min(...boxes.map((b) => b.minY)),
      maxX: Math.max(...boxes.map((b) => b.maxX)),
      maxY: Math.max(...boxes.map((b) => b.maxY)),
    },
  };
}

describe('nest on several sheets: every sheet in the cutting files (nesting-alle-plader-01)', () => {
  it('facit: 11 + 1 parts, and the text left on the parts is counted per sheet and layer', () => {
    const { doc, quantities } = k2Fixture();
    const res = nest(doc, doc.entities.map((e) => e.id), quantities);
    expect(res.sheets.map((s) => s.placedCount)).toEqual([11, 1]);
    // 4 plates A with one text each on layer 0 (a cutting layer), all on sheet 1. The bend line of the 4 plates B
    // travels with its plate as marking (nesting-bukkelinjer-02), so it is in the file and not left out.
    expect(res.sheets.map((s) => [s.textsLeft, s.linesLeft])).toEqual([[4, 0], [0, 0]]);
    const text0 = { layer: '0', texts: 4, lines: 0, other: 0 };
    expect(res.leftOut).toEqual({ unplaced: 0, texts: 4, lines: 0, other: 0, byLayer: [text0] });
    // When only the outlines are selected, the bend line is not nested with them: it lies on the part, is not cut and
    // is named with its layer.
    const outlinesOnly = doc.entities.filter((e) => e.type !== 'text' && e.layer !== 'BEND').map((e) => e.id);
    expect(nest(doc, outlinesOnly, quantities).leftOut).toEqual({
      unplaced: 0, texts: 4, lines: 4, other: 0, byLayer: [text0, { layer: 'BEND', texts: 0, lines: 4, other: 0 }],
    });
  });

  it('one file per sheet holds exactly that sheet, at (0, 0): outlines, holes and outer size read back', () => {
    const { doc, quantities } = k2Fixture();
    const res = nest(doc, doc.entities.map((e) => e.id), quantities);
    const files = nestExportFiles('each', res.sheets.length).map(([i]) => readBack(writeDxf(buildSheetLocalExportDocument(doc, res, i)!.exportDoc)));
    expect(files.map((f) => [f.outlines, f.holes, f.texts])).toEqual([[11, 4, 0], [1, 0, 0]]);
    for (const f of files) {
      expect(f.box.minX).toBeGreaterThanOrEqual(5 - 1e-6);
      expect(f.box.minY).toBeGreaterThanOrEqual(5 - 1e-6);
      expect(f.box.maxX).toBeLessThanOrEqual(995 + 1e-6);
      expect(f.box.maxY).toBeLessThanOrEqual(495 + 1e-6);
    }
    const sheet2 = files[1].box;
    expect([sheet2.maxX - sheet2.minX, sheet2.maxY - sheet2.minY].sort((x, y) => x - y)).toEqual([150, 200]);
    const all = readBack(writeDxf(buildSheetLocalExportDocument(doc, res, 'all')!.exportDoc));
    expect([all.outlines, all.holes]).toEqual([12, 4]);
  });

  it('the scope starts on every sheet; a single sheet is a choice and falls back when it no longer exists', () => {
    expect(nestExportFiles('each', 2)).toEqual([[0], [1]]);
    expect(nestExportFiles('combined', 2)).toEqual([[0, 1]]);
    expect(nestExportFiles(1, 2)).toEqual([[1]]);
    expect(normalizeNestExportScope(3, 2)).toBe('each');
    expect(normalizeNestExportScope('combined', 1)).toBe('each');
    expect(nestExportFiles(0, 1)).toEqual([[0]]);
    expect(parseNestExportScope('sheet-2')).toBe(1);
    expect(parseNestExportScope('nonsense')).toBe('each');
  });

  it('the message counts sheets, files and parts per file and names what is not in the files', () => {
    const sheets = [{ parts: 11, textsLeft: 4, linesLeft: 3 }, { parts: 1, textsLeft: 0, linesLeft: 1 }];
    const base = { sheets, unplaced: 0, format: 'DXF', lang: 'en' as const };
    expect(nestSheetFilesMessage({ ...base, scope: 'each', file: 'k2_nested_sheets.zip' })).toBe(
      'Exported 2 sheets as 2 DXF files in “k2_nested_sheets.zip”. Parts per file: sheet 1: 11, sheet 2: 1. ' +
        'Not in the files: engraving texts: 4, open lines (bend lines): 4.',
    );
    expect(nestSheetFilesMessage({ ...base, scope: 'combined', file: 'k2_nested_all_sheets.dxf' })).toBe(
      'Exported 2 sheets in 1 DXF file “k2_nested_all_sheets.dxf”. Parts in the file: 12 (sheet 1: 11, sheet 2: 1). ' +
        'Not in the file: engraving texts: 4, open lines (bend lines): 4.',
    );
    expect(nestSheetFilesMessage({ ...base, scope: 1, unplaced: 2, file: 'k2_nested_sheet_2.dxf' })).toBe(
      'Exported only sheet 2 of 2, as DXF file “k2_nested_sheet_2.dxf”. Parts in the file: 1. ' +
        'Not in the file: other sheets (sheet 1: 11), unplaced parts: 2, open lines (bend lines): 1.',
    );
    expect(nestSheetFilesMessage({ ...base, sheets: [{ parts: 5 }], scope: 'each', file: 'r.dxf', remnant: true })).toBe(
      'Exported the remnant as DXF file “r.dxf”. Parts in the file: 5. Nothing else was left out.',
    );
    expect(nestExportScopeNote(1, sheets, 'en')).toBe('Only sheet 2 of 2 is exported. Parts not in the file: 11.');
    expect(nestExportScopeNote('each', sheets, 'en')).toBe('2 sheets: the export holds all of them.');
    expect(nestExportScopeNote('each', [sheets[0]], 'en')).toBe('');
    expect(nestExportButtonLabel('each', 2, 'en')).toMatch(/ZIP.*2 sheets/);
    expect(nestExportButtonLabel('combined', 2, 'en')).toMatch(/DXF.*2 sheets/);
    expect(nestExportButtonLabel('each', 1, 'en')).toBe('Export Sheet DXF');
  });

  it('every text is translated in all 13 languages and keeps its numbers', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    const sheets = [{ parts: 11, textsLeft: 4, linesLeft: 3 }, { parts: 1, textsLeft: 0, linesLeft: 1 }];
    const texts = (lang: (typeof SUPPORTED_APP_LANGUAGES)[number]) => [
      nestSheetFilesMessage({ scope: 'each', sheets, unplaced: 1, file: 'x.zip', format: 'DXF', lang }),
      nestSheetFilesMessage({ scope: 'combined', sheets, unplaced: 0, file: 'x.dxf', format: 'DXF', lang }),
      nestSheetFilesMessage({ scope: 0, sheets, unplaced: 0, file: 'x.dxf', format: 'DXF', lang }),
      nestSheetFilesMessage({ scope: 'each', sheets: [{ parts: 3 }], unplaced: 0, file: 'x.dxf', format: 'DXF', lang }),
      nestSheetFilesMessage({ scope: 'each', sheets: [{ parts: 3 }], unplaced: 0, file: 'x.dxf', format: 'DXF', remnant: true, lang }),
      nestExportScopeNote(0, sheets, lang),
      nestExportScopeNote('each', sheets, lang),
      nestExportButtonLabel(0, 2, lang),
      nestExportButtonLabel('each', 2, lang),
    ];
    const en = texts('en');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      const got = texts(lang);
      got.forEach((t, i) => {
        expect(t, `${lang} #${i}`).not.toBe(en[i]);
        expect(t, `${lang} #${i}`).not.toMatch(/\{\w+\}|Exported|sheet|engraving|unplaced/);
      });
      expect(got[0], lang).toMatch(/11/);
      expect(got[0], lang).toMatch(/4/);
    }
  });

  it('after Apply the drawing knows its sheets: the notice and every sheets-only export count them', () => {
    const big = (doc: CadDocument) => [{ ...makeBaseProps(doc), id: createId(), layer: '0', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 900 }, { x: 1200, y: 900 }, { x: 1200, y: 950 }, { x: 0, y: 950 }] } as CadEntity];
    const { doc, quantities } = k2Fixture(big);
    const res = nest(doc, doc.entities.map((e) => e.id), quantities);
    expect(res.leftOut.unplaced).toBe(1);
    const info = inspectNestExport(res.doc);
    expect(info.sheetParts).toEqual([{ sheet: 0, parts: 11 }, { sheet: 1, parts: 1 }]);
    expect(info.left).toEqual({ unplaced: 1, texts: 4, lines: 0, other: 0, byLayer: [{ layer: '0', texts: 4, lines: 0, other: 0 }] });
    expect(nestAppliedSummary(info, 'en')).toBe(
      '2 sheets: sheet 1: 11, sheet 2: 1. Not on the sheets: unplaced parts: 1, on the parts (texts on layer 0: 4).',
    );
    expect(nestSheetsExportedLog('k2_sheets.svg', info, 'en')).toBe(
      'Sheets only: “k2_sheets.svg” holds the packed parts (12) without the originals and sheet frames. ' +
        '2 sheets: sheet 1: 11, sheet 2: 1. Not in the file: unplaced parts: 1, on the parts (texts on layer 0: 4).',
    );
    // A nest saved before the layers were counted keeps its old words.
    expect(nestAppliedSummary({ ...info, left: { unplaced: 0, texts: 2, lines: 1 } }, 'en')).toBe(
      '2 sheets: sheet 1: 11, sheet 2: 1. Not on the sheets: engraving texts: 2, open lines (bend lines): 1.',
    );
    // A nest saved before parts carried their sheet keeps the old message.
    const old = { ...res.doc, entities: res.doc.entities.map((e) => (e.nestCopy ? { ...e, nestCopy: { run: e.nestCopy.run, role: e.nestCopy.role, sourceIds: e.nestCopy.sourceIds, place: e.nestCopy.place } } : e)) };
    expect(nestSheetsExportedLog('a.dxf', inspectNestExport(old), 'en')).toBe(
      'Sheets only: “a.dxf” holds the packed parts (12) without the originals and sheet frames.',
    );
  });
});
