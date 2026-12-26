import { describe, expect, it } from 'vitest';
import { parseDxf } from './parser';
import { guessedSheetPapers, paperFromMediaName } from './sheetPaper';

/**
 * toast-over-gembanner-01 (User Test S4): an empty Layout2 with paper 0×0 became A4 without a word. A sheet whose
 * file names its paper keeps that paper; a sheet with no paper at all keeps the guessed size and is reported.
 * Synthetic DXF modelled on a drawing template's unused layouts (no customer file).
 */
const j = (a: (string | number)[]) => a.join('\r\n') + '\r\n';
const layout = (handle: string, name: string, tab: number, owner: string, plot: (string | number)[], lim: [number, number]) => [
  0, 'LAYOUT', 5, handle, 100, 'AcDbPlotSettings', 1, '', ...plot, 73, 0, 142, 1, 143, 1,
  100, 'AcDbLayout', 1, name, 70, 1, 71, tab, 10, 0, 20, 0, 11, lim[0], 21, lim[1], 330, owner,
];
const dxf = j([
  0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 70, 4,
  0, 'BLOCK_RECORD', 5, '1F', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space',
  0, 'BLOCK_RECORD', 5, '1B', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space',
  0, 'BLOCK_RECORD', 5, '1C', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space0',
  0, 'BLOCK_RECORD', 5, '1D', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space1',
  0, 'BLOCK_RECORD', 5, '1E', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space2',
  0, 'ENDTAB', 0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES', 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 100, 21, 0, 0, 'ENDSEC',
  0, 'SECTION', 2, 'OBJECTS',
  ...layout('A1', 'Layout1', 1, '1B', [4, 'ISO_A1_(841.00_x_594.00_MM)', 44, 841, 45, 594, 72, 1], [841, 594]),
  // An unused template layout: no paper size and no paper name, default 12×9 inch limits.
  ...layout('A2', 'Layout2', 2, '1C', [44, 0, 45, 0, 72, 0], [12, 9]),
  // No paper size, but the paper is named: kept.
  ...layout('A3', 'Plan A3', 3, '1D', [4, 'ISO_A3_(420.00_x_297.00_MM)', 44, 0, 45, 0, 72, 1], [12, 9]),
  ...layout('A4', 'US B', 4, '1E', [4, 'ANSI_B_(17.00_x_11.00_Inches)', 44, 0, 45, 0, 72, 0], [12, 9]),
  0, 'ENDSEC', 0, 'EOF',
]);

describe('sheet paper when the file gives no paper size (S4)', () => {
  it('keeps the paper the file names, and reports only the sheet with no paper at all', async () => {
    const doc = await parseDxf(dxf, 'template-layouts.dxf');
    const sheets = Object.fromEntries(doc.layouts.map((l) => [l.name, `${l.paperSize} ${l.orientation}`]));
    expect(sheets).toEqual({ Layout1: 'A1 landscape', Layout2: 'A4 landscape', 'Plan A3': 'A3 landscape', 'US B': 'ANSI B landscape' });
    expect(guessedSheetPapers(doc)).toEqual(['Layout2']);
  });

  it('reads canonical media names in mm and inches, and plain names', () => {
    expect(paperFromMediaName('ISO_A3_(420.00_x_297.00_MM)')).toEqual({ w: 420, h: 297 });
    expect(paperFromMediaName('ISO_full_bleed_A4_(297.00_x_210.00_MM)')).toEqual({ w: 297, h: 210 });
    const b = paperFromMediaName('ANSI_B_(17.00_x_11.00_Inches)')!;
    expect([b.w, b.h].map((v) => Math.round(v * 10) / 10)).toEqual([431.8, 279.4]);
    expect(paperFromMediaName('Letter')).toEqual({ w: 279.4, h: 215.9 });
    expect(paperFromMediaName('A4')).toEqual({ w: 297, h: 210 });
    for (const none of ['', undefined, 'none_device', 'User1234', '(0.00_x_0.00_MM)']) expect(paperFromMediaName(none)).toBeNull();
  });

  it('reports nothing for a drawing whose sheets all have a paper', async () => {
    const doc = await parseDxf(dxf.replace(/44\r\n0\r\n45\r\n0\r\n72\r\n0\r\n73/, '44\r\n297\r\n45\r\n210\r\n72\r\n1\r\n73'), 'all-paper.dxf');
    expect(guessedSheetPapers(doc)).toEqual([]);
  });
});
