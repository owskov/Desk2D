import { describe, expect, it } from 'vitest';
import { createBlankDocument, hasOnlyDecimalCommas, makeBaseProps, type CadDocument, type TableEntity } from '@core/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { evaluateTableFormulas, exportTableToCsv, parseCsvToTableData } from './fieldsAndFormulas';

function makeTable(cells: string[][], title?: string): TableEntity {
  const doc = createBlankDocument();
  const rows = cells.length;
  const cols = cells[0]?.length ?? 0;
  return {
    ...(makeBaseProps(doc) as Omit<TableEntity, 'type'>),
    type: 'table',
    position: { x: 0, y: 100 },
    rows,
    cols,
    colWidths: Array(cols).fill(60),
    rowHeights: Array(rows).fill(12),
    textHeight: 5,
    title,
    cells,
  };
}

function pdfTextStrings(bytes: Uint8Array): string[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out: string[] = [];
  for (const stream of streams) {
    if (!/\bTj\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let prev = '';
    for (const t of toks) {
      if (t === 'Tj' && prev.startsWith('(') && prev.endsWith(')')) {
        const decoded = prev
          .slice(1, -1)
          .replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)))
          .replace(/\\([()\\])/g, '$1');
        out.push(decoded);
      }
      prev = t;
    }
  }
  return out;
}

function dxfTextValues(dxf: string): string[] {
  const parsed = parseDxf(dxf, 'table-formulas.dxf');
  return parsed.entities
    .filter((e): e is Extract<typeof e, { type: 'text' | 'mtext' }> => e.type === 'text' || e.type === 'mtext')
    .map((e) => e.text);
}

describe('Table formula units', () => {
  it('refreshes only results that depend on units when opening a saved table', () => {
    const table = makeTable([
      ['120 mm', '2 cm', '60', '120', '240'],
      ['1.5', '7', '0.214286', '0.428572', ''],
    ]);
    table.formulas = {
      '0,2': '=A1/B1', '0,3': '=C1*2', '0,4': '=SUM(D1;D1)',
      '1,2': '=A2/B2', '1,3': '=C2*2',
    };
    const result = evaluateTableFormulas(table, { refreshUnitFormulasOnly: true });
    expect(result.cells[0].slice(2)).toEqual(['#VALUE!', '#VALUE!', '#VALUE!']);
    expect(result.cells[1]).toEqual(table.cells[1]);
    expect(result.formulas).toEqual(table.formulas);
  });

  it.each([
    ['120 mm', '2 cm'], ['12 cm', '20 mm'], ['-1,5 m', '2.5 ft'], ['12 in', '1 ft'], ['12"', "1'"],
    ['1 m²', '2 cm2'], ['1 m3', '2 dm³'], ['1 m³', '2 L'], ['1 kg', '2 g'], ['1 rad', '2°'],
    ['1 Mm', '2 mm'], ['1 Mm²', '2 mm²'], ['1 Mm3', '2 mm³'],
    ['1 MPa', '1 mPa'], ['1 MW', '1 mW'], ['1 MN', '1 mN'], ['1 MHz', '1 mHz'],
    ['1 MV', '1 mV'], ['1 MA', '1 mA'], ['1 Mg', '1 mg'], ['1 ML', '1 ml'], ['1 Mbar', '1 mbar'],
    ['1 kPa', '1 bar'], ['1 kNm', '1 Nm'], ['1 nm', '1 mm'], ['1 €', '1 usd'],
  ])('rejects scale mismatches for %s and %s without converting or dropping errors', (a, b) => {
    const table = makeTable([
      [a, b, '=A1/B1', '=A1*B1', '=B1-A1', '=A1+B1'],
      ['=SUM(A1:B1)', '=AVERAGE(A1:B1)', '=MIN(A1:B1)', '=MAX(A1:B1)', '=COUNT(A1:B1)', '=COUNT(C1:D1)'],
      ['=A1*2', '=SUM(B1;B1)', '=A3/B3', '=MAX(1;SUM(C3;1))', '=C1+1', '=AVERAGE(A1;B1)*2'],
    ]);
    const error = '#VALUE!';
    const { cells } = evaluateTableFormulas(table);
    expect(cells[0].slice(2)).toEqual([error, error, error, error]);
    expect(cells[1]).toEqual([error, error, error, error, '2', error]);
    expect(cells[2].slice(2)).toEqual([error, error, error, error]);
  });

  it.each([['MM', 'mm'], ['KG', 'kg'], ['m²', 'm2'], ['m3', 'm³'], ['μm', 'um'], ['"', 'in'], ["'", 'ft'],
    ['MPa', 'MPa'], ['mW', 'mW'], ['Nm', 'Nm'], ['MM²', 'mm2']])('accepts equivalent %s and %s', (a, b) => {
    const { cells } = evaluateTableFormulas(makeTable([
      [`12 ${a}`, `2 ${b}`, '=A1/B1', '=A1*B1', '=SUM(A1:B1)', '=A1+B1'],
    ]));
    expect(cells[0].slice(2)).toEqual(['6', '24', '14', '14']);
  });

  it('keeps scalars, blanks and different quantities, and rejects ambiguous or incompatible sums', () => {
    const { cells } = evaluateTableFormulas(makeTable([
      ['-1,5 stk', '2 kr', '=A1*B1', '=B1/2', '=2*B1', '=COUNT(A1:B1)'],
      ['-2.5 m²', '2 m³', '=A2*B2', '=B2/A2', '', '=SUM(A2;E2)'],
      ['1 Nm', '1 nm', '=A3+B3', '1 NM', '=SUM(D3)', '=D3*2'],
      ['', '', '=A1*A4', '=B1/B4', '=SUM(A4:B4)', '=COUNT(A4:B4)'],
    ]));
    expect(cells[0].slice(2)).toEqual(['-3', '1', '4', '2']);
    expect(cells[1].slice(2)).toEqual(['-5', '-0.8', '', '-2.5']);
    expect(cells[2].slice(2)).toEqual(['#VALUE!', '1 NM', '#VALUE!', '#VALUE!']);
    expect(cells[3].slice(2)).toEqual(['0', '#DIV/0!', '0', '0']);
  });
});

describe('Table formulas with decimal commas, units, thousands, and strict errors (tabel-formler-01)', () => {
  // Independent facit tables — all expected outputs computed independently without app formula logic.

  it('Facit 1 (DA): reproduces Fund 7 — 12,5 and 4,5 in SUM and product formulas', () => {
    const tbl = makeTable([
      ['Emne', 'Antal', 'Længde', 'Total'],
      ['Plade A', '2', '12,5', '=B2*C2'],
      ['Plade B', '3', '4,5', '=B3*C3'],
      ['Sum', '=SUM(B2:B3)', '=SUM(C2:C3)', '=SUM(D2:D3)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[1][3]).toBe('25');
    expect(out.cells[2][3]).toBe('13,5');
    expect(out.cells[3][1]).toBe('5');
    expect(out.cells[3][2]).toBe('17');
    expect(out.cells[3][3]).toBe('38,5');
  });

  it('Facit 2 (DA): mixed decimals, float noise cleanup (0,1+0,2), AVG/MIN/MAX/COUNT', () => {
    const tbl = makeTable([
      ['Post', 'Værdi'],
      ['A', '0,1'],
      ['B', '0,2'],
      ['C', '12,5'],
      ['D', '4,25'],
      ['A+B', '=SUM(B2:B3)'],
      ['Alle', '=SUM(B2:B5)'],
      ['Snit', '=AVERAGE(B2:B5)'],
      ['Min', '=MIN(B2:B5)'],
      ['Max', '=MAX(B2:B5)'],
      ['Antal', '=COUNT(B2:B5)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[5][1]).toBe('0,3');
    expect(out.cells[6][1]).toBe('17,05');
    expect(out.cells[7][1]).toBe('4,2625');
    expect(out.cells[8][1]).toBe('0,1');
    expect(out.cells[9][1]).toBe('12,5');
    expect(out.cells[10][1]).toBe('4');
  });

  it('Facit 3 (DA): European thousands (1.250,00) with fixed 2 decimals preserved in SUM/AVG/product', () => {
    const tbl = makeTable([
      ['Vare', 'Pris'],
      ['Maskine', '1.250,00'],
      ['Beslag', '750,50'],
      ['Stel', '2.500,00'],
      ['Total', '=SUM(B2:B4)'],
      ['Snit', '=AVERAGE(B2:B4)'],
      ['Dobbelt', '=B2*2'],
      ['Poster', '=COUNT(B2:B4)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[4][1]).toBe('4500,50');
    expect(out.cells[5][1]).toBe('1500,17');
    expect(out.cells[6][1]).toBe('2500,00');
    expect(out.cells[7][1]).toBe('3');
  });

  it('Facit 4 (DE): German parts list with units (mm, kg, €), space thousands, and semicolon args', () => {
    const tbl = makeTable([
      ['Teil', 'Länge', 'Menge', 'Preis', 'Summe', 'Masse'],
      ['Blech', '12,5 mm', '4 stk', '12,50 €', '=C2*D2', '1 250,50 kg'],
      ['Winkel', '4,5 mm', '2 stk', '8,25 €', '=C3*D3', '249,50 kg'],
      ['Leiste', '3,25 mm', '1 stk', '4,00 €', '=C4*D4', '50,00 kg'],
      ['Gesamt', '=SUM(B2:B4)', '=SUM(B2; B4)', '=SUM(12,5; 4,5)', '=SUM(E2:E4)', '=SUM(F2:F4)'],
      ['Mittel', '=AVERAGE(B2:B4)', '=SUM(B2, B3)', '', '', ''],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[1][4]).toBe('50,00');
    expect(out.cells[2][4]).toBe('16,50');
    expect(out.cells[3][4]).toBe('4,00');
    expect(out.cells[4][1]).toBe('20,25');
    expect(out.cells[4][2]).toBe('15,75');
    expect(out.cells[4][3]).toBe('17');
    expect(out.cells[4][4]).toBe('70,50');
    expect(out.cells[4][5]).toBe('1550,00');
    expect(out.cells[5][1]).toBe('6,75');
    expect(out.cells[5][2]).toBe('17');
  });

  it('Facit 5 (DE): integer cells with decimal-comma formula constants, grouping parens, and German fallback', () => {
    const tbl = makeTable([
      ['Wert', 'Ergebnis'],
      ['10', '=SUM(A2:A4)*1,25'],
      ['20', '=(A2+A3)*0,25'],
      ['30', '=A2/3'],
      ['Kombi', '=SUM((12,5+4,5), A2)'],
    ]);
    const out = evaluateTableFormulas(tbl, { decimalSeparator: ',' });
    expect(out.cells[1][1]).toBe('75');
    expect(out.cells[2][1]).toBe('7,5');
    expect(out.cells[3][1]).toBe('3,333333');
    expect(out.cells[4][1]).toBe('27');
  });

  it('Facit 6 (EN): English thousands (1,250.00 / 1,000,000), units, comma args, and MAX(10,20) compatibility', () => {
    const tbl = makeTable([
      ['Item', 'Cost', 'Length'],
      ['Frame', '1,250.00', '12.5 mm'],
      ['Door', '750.50', '4.25 mm'],
      ['Lot', '1,000,000', ''],
      ['Sum', '=SUM(B2:B3)', '=SUM(C2:C3)'],
      ['CommaArgs', '=SUM(B2,B3)', '=SUM(1.5, 2.5)'],
      ['Compat', '=B4+500', '=MAX(10,20)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[4][1]).toBe('2000.50');
    expect(out.cells[4][2]).toBe('16.75');
    expect(out.cells[5][1]).toBe('2000.50');
    expect(out.cells[5][2]).toBe('4');
    expect(out.cells[6][1]).toBe('1000500');
    expect(out.cells[6][2]).toBe('20');
  });

  it('Facit 7 (EN): legacy dot-decimal drawings keep exact previous behavior', () => {
    const tbl = makeTable([
      ['Item', 'Qty', 'Price', 'Total', 'Fine'],
      ['Bolt', '4', '2.5', '=B2*C2', '0.125'],
      ['Nut', '4', '1.5', '=B3*C3', '0.375'],
      ['Washer', '8', '0.5', '=B4*C4', '1234.567'],
      ['Summary', '=AVG(B2:B4)', '=SUM(C2:C4)', '=(D2+D3+D4)*1.25', '=SUM(E2:E3)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[1][3]).toBe('10');
    expect(out.cells[2][3]).toBe('6');
    expect(out.cells[3][3]).toBe('4');
    expect(out.cells[4][1]).toBe('5.333333');
    expect(out.cells[4][2]).toBe('4.5');
    expect(out.cells[4][3]).toBe('25');
    expect(out.cells[4][4]).toBe('0.5');
  });

  it('Facit 8 (DA/DE/EN): empty cells and headers skip, but text in calculated cells shows #VALUE!', () => {
    const tbl = makeTable([
      ['Emne', 'Længde (mm)', 'Pris', 'Total'],
      ['Plade', '12,5', '10,0', '=B2*C2'],
      ['Beslag', '', 'TBD', '=B3*C3'],
      ['Skinne', '4,5', '5,0', '=B4*C4'],
      ['HeaderRange', '=SUM(B1:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)'],
      ['RowRange', '=SUM(A2:C2)', '=AVERAGE(C2:C4)', '=B2+C3'],
      ['SingleRef', '=SUM(C2, C3)', '=C3+1', '=MIN(C2:C4)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    // B1 ("Længde (mm)") is header row and B3 is empty -> skipped -> 12,5 + 4,5 = 17
    expect(out.cells[4][1]).toBe('17');
    // A2 ("Plade") is left row header in A2:C2 -> skipped -> 12,5 + 10,0 = 22,5
    expect(out.cells[5][1]).toBe('22,5');
    // C3 ("TBD") is text in a calculated cell -> must NEVER become 0 silently!
    expect(out.cells[2][3]).toBe('#VALUE!');
    expect(out.cells[4][2]).toBe('#VALUE!');
    expect(out.cells[4][3]).toBe('#VALUE!');
    expect(out.cells[5][2]).toBe('#VALUE!');
    expect(out.cells[5][3]).toBe('#VALUE!');
    expect(out.cells[6][1]).toBe('#VALUE!');
    expect(out.cells[6][2]).toBe('#VALUE!');
    expect(out.cells[6][3]).toBe('#VALUE!');
  });

  it('Facit 9 (DA/DE/EN): ambiguous numbers, bad commas, unknown units, and conflicting units report errors', () => {
    const tbl = makeTable([
      ['Case', 'A', 'B', 'Result'],
      ['AmbComma', '1,250', '4,5', '=SUM(B2:C2)'],
      ['AmbDot', '1.250', '4.5', '=SUM(B3:C3)'],
      ['TrailComma', '12,', '4,5', '=B4+C4'],
      ['PointComma', '50,-90', '1', '=B5+C5'],
      ['SpaceComma', '12, 5', '1', '=B6+C6'],
      ['BadGroupEU', '1.25,00', '1', '=B7+C7'],
      ['BadGroupEN', '1,25.00', '1', '=B8+C8'],
      ['Dimensions', '12,5 x 4,5', '1', '=SUM(B9:C9)'],
      ['UnknownUnit', '12,5 foo', '1', '=B10+C10'],
      ['PartCode', '3A', '1', '=B11+C11'],
      ['UnitMismatch', '12,5 mm', '4,5 m', '=SUM(B12:C12)'],
      ['UnitPlus', '12,5 mm', '4,5 cm', '=B13+C13'],
      ['BadFormulaComma', '1', '2', '=12, + 4'],
      ['BadFormulaPair', '1', '2', '=50,-90'],
    ]);
    const out = evaluateTableFormulas(tbl);
    for (let r = 1; r <= 12; r++) {
      expect(out.cells[r][3], `Row ${r} (${tbl.cells[r][0]})`).toBe('#VALUE!');
    }
    expect(out.cells[13][3]).toBe('#ERR!');
    expect(out.cells[14][3]).toBe('#ERR!');
  });

  it('Facit 10 (DA): chained formula cells with 3-decimal intermediate (3,125) and repeating rounding', () => {
    const tbl = makeTable([
      ['Input', 'Kvart', 'Halv', 'Tredjedel'],
      ['12,5', '=A2/4', '=B2*2', '=C2/3'],
      ['4,5', '=A3/4', '=B3*2', '=AVERAGE(A2:A3)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[1][1]).toBe('3,125');
    expect(out.cells[1][2]).toBe('6,25');
    expect(out.cells[1][3]).toBe('2,08');
    expect(out.cells[2][1]).toBe('1,125');
    expect(out.cells[2][2]).toBe('2,25');
    expect(out.cells[2][3]).toBe('8,5');
  });

  it('Facit 11 (DA/DE/EN): negative numbers, leading comma, scientific notation, big EU thousands, and edit recovery', () => {
    const tbl = makeTable([
      ['Label', 'A', 'B', 'Res'],
      ['Neg', '-12,5', '4,25', '=B2+C2'],
      ['LeadComma', ',5', ',25', '=SUM(B3:C3)'],
      ['Sci', '1,5e3', '250', '=B4+C4'],
      ['BigEU', '1.250.000', '500', '=B5+C5'],
      ['Recover', '12,5', 'TBD', '=SUM(B6:C6)'],
    ]);
    const out = evaluateTableFormulas(tbl);
    expect(out.cells[1][3]).toBe('-8,25');
    expect(out.cells[2][3]).toBe('0,75');
    expect(out.cells[3][3]).toBe('1750');
    expect(out.cells[4][3]).toBe('1250500');
    expect(out.cells[5][3]).toBe('#VALUE!');

    // Editing TBD -> 4,5 recovers from #VALUE! using stored formula
    const fixed = evaluateTableFormulas({
      ...out,
      cells: out.cells.map((row, r) => (r === 5 ? [row[0], row[1], '4,5', row[3]] : [...row])),
    });
    expect(fixed.cells[5][3]).toBe('17');
  });

  it('Facit 12 (DA/DE/EN): .f2d, DXF, DWG, PDF, and CSV exports all match the screen results', async () => {
    const doc: CadDocument = createBlankDocument();
    const daTable = evaluateTableFormulas(
      makeTable(
        [
          ['Emne', 'Pris', 'Længde'],
          ['Plade', '1.250,00', '12,5 mm'],
          ['Beslag', '750,50', '4,5 mm'],
          ['Fejl', 'TBD', '1,250'],
          ['Sum', '=SUM(B2:B3)', '=SUM(C2:C3)'],
          ['FejlSum', '=SUM(B2:B4)', '=SUM(C2:C4)'],
        ],
        'Stykliste DA',
      ),
    );
    const enTable = evaluateTableFormulas(
      makeTable(
        [
          ['Item', 'Cost'],
          ['Frame', '1,250.00'],
          ['Door', '750.50'],
          ['Total', '=SUM(B2:B3)'],
        ],
        'BOM EN',
      ),
    );
    enTable.position = { x: 250, y: 100 };
    doc.entities = [daTable, enTable];

    // Expected screen values
    expect(daTable.cells[4][1]).toBe('2000,50');
    expect(daTable.cells[4][2]).toBe('17');
    expect(daTable.cells[5][1]).toBe('#VALUE!');
    expect(daTable.cells[5][2]).toBe('#VALUE!');
    expect(enTable.cells[3][1]).toBe('2000.50');

    // 1. .f2d round-trip (cells + formulas preserved, re-evaluation matches)
    const f2dJson = serializeProject(doc);
    const f2dDoc = deserializeProject(f2dJson, 'tables.f2d');
    const f2dDa = f2dDoc.entities[0] as TableEntity;
    const f2dEn = f2dDoc.entities[1] as TableEntity;
    expect(f2dDa.cells).toEqual(daTable.cells);
    expect(f2dDa.formulas).toEqual(daTable.formulas);
    expect(evaluateTableFormulas(f2dDa).cells).toEqual(daTable.cells);
    expect(f2dEn.cells).toEqual(enTable.cells);
    expect(evaluateTableFormulas(f2dEn).cells).toEqual(enTable.cells);

    // 2. DXF export contains exact evaluated results
    const dxf = writeDxf(doc);
    const dxfTexts = dxfTextValues(dxf);
    expect(dxfTexts).toContain('2000,50');
    expect(dxfTexts).toContain('17');
    expect(dxfTexts).toContain('#VALUE!');
    expect(dxfTexts).toContain('2000.50');

    // 3. DWG R2000 export contains exact evaluated results
    const dwgBytes = writeDwgR2000(doc);
    const dwgParsed = await parseDwg(dwgBytes, 'tables.dwg');
    const dwgTexts = dwgParsed.doc.entities
      .filter((e): e is Extract<typeof e, { type: 'text' | 'mtext' }> => e.type === 'text' || e.type === 'mtext')
      .map((e) => e.text);
    expect(dwgTexts).toContain('2000,50');
    expect(dwgTexts).toContain('17');
    expect(dwgTexts).toContain('#VALUE!');
    expect(dwgTexts).toContain('2000.50');

    // 4. PDF export contains exact evaluated results
    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfTexts = pdfTextStrings(pdfBytes);
    expect(pdfTexts).toContain('2000,50');
    expect(pdfTexts).toContain('17');
    expect(pdfTexts).toContain('#VALUE!');
    expect(pdfTexts).toContain('2000.50');

    // 5. CSV export matches screen and RFC-4180 round-trips comma decimals cleanly
    const csvDa = exportTableToCsv(daTable);
    expect(csvDa).toContain('"2000,50"');
    expect(parseCsvToTableData(csvDa).cells).toEqual(daTable.cells);
    const csvEn = exportTableToCsv(enTable);
    expect(csvEn).toContain('2000.50');
    expect(parseCsvToTableData(csvEn).cells).toEqual(enTable.cells);
  });

  it('reuses the shared coords.ts comma rule (comma is decimal only when followed by a digit)', () => {
    expect(hasOnlyDecimalCommas('12,5')).toBe(true);
    expect(hasOnlyDecimalCommas(',5')).toBe(true);
    expect(hasOnlyDecimalCommas('1.250,00')).toBe(true);
    expect(hasOnlyDecimalCommas('12,')).toBe(false);
    expect(hasOnlyDecimalCommas('50,-90')).toBe(false);
    expect(hasOnlyDecimalCommas('12, 5')).toBe(false);
  });
});
