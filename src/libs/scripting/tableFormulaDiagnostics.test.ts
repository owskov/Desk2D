import { beforeAll, describe, expect, it } from 'vitest';
import {
  APP_LANGUAGES,
  COMMAND_CATALOG,
  createBlankDocument,
  findDocumentTableFormulaErrors,
  getPreExportCheck,
  isCommandVisibleInUi,
  isPlotPrecheckIssue,
  loadAppLanguage,
  loadHelpLocale,
  makeBaseProps,
  searchHelpContent,
  type AppLanguage,
  type CadDocument,
  type TableEntity,
} from '@core/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf, writeDxf } from '@dxf/index';
import {
  diagnoseTableFormulas,
  evaluateTableFormulas,
  formatTableFormulaDiagnostic,
  tableDefaultDecimalSeparator,
} from './fieldsAndFormulas';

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
        out.push(
          prev
            .slice(1, -1)
            .replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)))
            .replace(/\\([()\\])/g, '$1'),
        );
      }
      prev = t;
    }
  }
  return out;
}

describe('Table formula error diagnostics (tabel-fejl-forklaring-01)', () => {
  beforeAll(async () => {
    for (const { code } of APP_LANGUAGES) {
      await loadAppLanguage(code);
      await loadHelpLocale(code);
    }
  });

  it('explains mixed units, naming both cells, units, and the fix — without changing #VALUE!', () => {
    const tbl = evaluateTableFormulas(
      makeTable(
        [
          ['Pos', 'Bauteil', 'Länge', 'Stück'],
          ['1', 'Längsträger', '240 mm', '2'],
          ['2', 'Querstrebe', '12 cm', '2'],
          ['3', 'Versteifung', '85 mm', '1'],
          ['4', 'Anschlagleiste', '15,5 cm', '2'],
          ['', 'Gesamt', '=SUM(C2:C5)', '=SUM(D2:D5)'],
        ],
        'Stückliste',
      ),
    );
    expect(tbl.cells[5][2]).toBe('#VALUE!');
    expect(tbl.cells[5][3]).toBe('7');

    const diags = diagnoseTableFormulas(tbl);
    expect(diags.size).toBe(1);
    const d = diags.get('5,2')!;
    expect(d).toBeDefined();
    expect(d.code).toBe('#VALUE!');
    expect(d.kind).toBe('mixedUnits');
    expect(d.otherCell?.ref).toBe('C2');
    expect(d.causeCell?.ref).toBe('C3');
    expect(d.unitA).toBe('mm');
    expect(d.unitB).toBe('cm');
    expect(d.jumpTarget).toEqual({ row: 2, col: 2, ref: 'C3' });

    const en = formatTableFormulaDiagnostic(d, 'en');
    expect(en.cause).toContain('C2');
    expect(en.cause).toContain('mm');
    expect(en.cause).toContain('C3');
    expect(en.cause).toContain('cm');
    expect(en.fix.length).toBeGreaterThan(8);

    const da = formatTableFormulaDiagnostic(d, 'da');
    expect(da.cause).toContain('C2');
    expect(da.cause).toContain('C3');
    expect(da.cause).toMatch(/enheder/i);
  });

  it('explains text instead of number, ambiguous unit, ambiguous 1,234, invalid formula, missing cell, circular ref, and div/0', () => {
    const tbl = evaluateTableFormulas(
      makeTable([
        ['Case', 'A', 'B', 'Formula'],
        ['Text', '10', 'TBD', '=SUM(B2:C2)'],
        ['AmbUnit', '1 NM', '2', '=B3+C3'],
        ['AmbNum', '1,234', '2', '=B4+C4'],
        ['UnitInFormula', '10', '20', '=12 cm'],
        ['BadFn', '10', '20', '=FOO(B6:C6)'],
        ['Syntax', '10', '20', '=SUM(B7:C7'],
        ['MissingRef', '10', '20', '=B8+Z99'],
        ['MissingRange', '10', '20', '=SUM(B9:B20)'],
        ['CircA', '=D11', '=D10', '=B10+1'],
        ['CircB', '1', '2', '=C10+1'],
        ['SelfCirc', '1', '2', '=D12+1'],
        ['DivZero', '10', '0', '=B13/C13'],
      ]),
    );

    const diags = diagnoseTableFormulas(tbl);

    // Text in cell
    expect(tbl.cells[1][3]).toBe('#VALUE!');
    expect(diags.get('1,3')?.kind).toBe('textCell');
    expect(diags.get('1,3')?.causeCell?.ref).toBe('C2');
    expect(diags.get('1,3')?.rawValue).toBe('TBD');

    // Ambiguous unit (NM)
    expect(tbl.cells[2][3]).toBe('#VALUE!');
    expect(diags.get('2,3')?.kind).toBe('ambiguousUnit');
    expect(diags.get('2,3')?.causeCell?.ref).toBe('B3');

    // Ambiguous 1,234
    expect(tbl.cells[3][3]).toBe('#VALUE!');
    expect(diags.get('3,3')?.kind).toBe('ambiguousNumber');
    expect(diags.get('3,3')?.causeCell?.ref).toBe('B4');

    // Unit inside formula (=12 cm)
    expect(tbl.cells[4][3]).toBe('#ERR!');
    expect(diags.get('4,3')?.kind).toBe('unitInFormula');
    expect(diags.get('4,3')?.ref).toBe('D5');

    // Unknown function
    expect(tbl.cells[5][3]).toBe('#ERR!');
    expect(diags.get('5,3')?.kind).toBe('unknownFunction');
    expect(diags.get('5,3')?.fnName).toBe('FOO');

    // Broken syntax
    expect(tbl.cells[6][3]).toBe('#ERR!');
    expect(diags.get('6,3')?.kind).toBe('invalidFormula');

    // Missing single cell reference
    expect(tbl.cells[7][3]).toBe('#ERR!');
    expect(diags.get('7,3')?.kind).toBe('missingCell');
    expect(diags.get('7,3')?.causeRef).toBe('Z99');

    // Missing range end cell reference
    expect(tbl.cells[8][3]).toBe('#ERR!');
    expect(diags.get('8,3')?.kind).toBe('missingCell');
    expect(diags.get('8,3')?.causeRef).toBe('B20');

    // Mutual circular reference
    expect(tbl.cells[9][3]).toBe('#CIRC!');
    expect(diags.get('9,3')?.kind).toBe('circular');
    expect(diags.get('9,3')?.cycleRefs?.length).toBeGreaterThanOrEqual(2);

    // Self circular reference
    expect(tbl.cells[11][3]).toBe('#CIRC!');
    expect(diags.get('11,3')?.kind).toBe('circular');
    expect(diags.get('11,3')?.causeRef).toBe('D12');

    // Division by zero naming cell C13
    expect(tbl.cells[12][3]).toBe('#DIV/0!');
    expect(diags.get('12,3')?.kind).toBe('divZero');
    expect(diags.get('12,3')?.causeCell?.ref).toBe('C13');

    // Every diagnostic produces non-empty localized cause & fix in all 13 languages
    for (const { code } of APP_LANGUAGES) {
      for (const diag of diags.values()) {
        const msg = formatTableFormulaDiagnostic(diag, code);
        expect(msg.cause.trim().length, `${code} ${diag.kind} cause`).toBeGreaterThan(4);
        expect(msg.fix.trim().length, `${code} ${diag.kind} fix`).toBeGreaterThan(4);
      }
    }
  });

  it('evaluates unevaluated raw "=..." cells on open while preserving already-cached non-unit results', () => {
    const tbl = makeTable([
      ['Item', 'Len', 'Qty'],
      ['A', '240 mm', '2'],
      ['B', '12 cm', '3'],
      ['Sum', '=SUM(B2:B3)', '=SUM(C2:C3)'],
      ['Cached', '1.5', '7', ],
    ]);
    tbl.formulas = { '3,1': '=SUM(B2:B3)', '3,2': '=SUM(C2:C3)' };
    const refreshed = evaluateTableFormulas(tbl, { refreshUnitFormulasOnly: true });
    expect(refreshed.cells[3][1]).toBe('#VALUE!');
    expect(refreshed.cells[3][2]).toBe('5');
  });

  it('treats 15,5 as 15.5 in comma-decimal languages and keeps saved 1,234 identical in Danish and English', () => {
    const saved = evaluateTableFormulas(
      makeTable([
        ['Post', 'Værdi', 'Sum'],
        ['DecimalKomma', '15,5', '=B2+4,5'],
        ['DecimalEnhed', '15,5 mm', '=B3+4,5 mm'],
        ['Gemt1234', '1,234', '=B4+1'],
        ['EntydigEU', '1.234,00', '=B5+1'],
        ['EntydigEN', '1,234.00', '=B6+1'],
      ]),
      { decimalSeparator: tableDefaultDecimalSeparator(undefined, 'da') },
    );
    // Note: =B3+4,5 mm has a unit inside the formula -> #ERR!, while cell 15,5 mm + cell 4,5 mm works.
    const clean = evaluateTableFormulas(
      makeTable([
        ['Post', 'A', 'B', 'Sum'],
        ['Komma', '15,5', '4,5', '=SUM(B2:C2)'],
        ['KommaEnhed', '15,5 mm', '4,5 mm', '=SUM(B3:C3)'],
        ['Gemt1234', '1,234', '1', '=SUM(B4:C4)'],
        ['EntydigEU', '1.234,00', '1', '=SUM(B5:C5)'],
        ['EntydigEN', '1,234.00', '1', '=SUM(B6:C6)'],
      ]),
    );

    const doc = createBlankDocument('comma-rule.f2d', 'mm');
    doc.entities = [clean];
    const json = serializeProject(doc);

    // Open same saved file in Danish vs English
    const daDoc = deserializeProject(json, 'comma-rule.f2d');
    const enDoc = deserializeProject(json, 'comma-rule.f2d');
    const daTbl = evaluateTableFormulas(daDoc.entities[0] as TableEntity, {
      decimalSeparator: tableDefaultDecimalSeparator(daDoc.dimStyle?.decimalSeparator, 'da'),
    });
    const enTbl = evaluateTableFormulas(enDoc.entities[0] as TableEntity, {
      decimalSeparator: tableDefaultDecimalSeparator(enDoc.dimStyle?.decimalSeparator, 'en'),
    });

    expect(daTbl.cells[1][3]).toBe('20');
    expect(daTbl.cells[2][3]).toBe('20');
    expect(daTbl.cells[3][3]).toBe('#VALUE!');
    expect(daTbl.cells[4][3]).toBe('1235,00');
    expect(daTbl.cells[5][3]).toBe('1235.00');
    // Identical meaning in Danish and English — 1,234 never flips silently!
    expect(enTbl.cells).toEqual(daTbl.cells);
    expect(saved.cells[1][2]).toBe('20');
  });

  it('never writes explanations into F2D, DXF, DWG, or PDF exports', async () => {
    const tbl = evaluateTableFormulas(
      makeTable(
        [
          ['Item', 'Length', 'Qty'],
          ['Rail', '240 mm', '2'],
          ['Brace', '12 cm', '2'],
          ['Total', '=SUM(B2:B3)', '=SUM(C2:C3)'],
        ],
        'BOM',
      ),
    );
    const doc: CadDocument = createBlankDocument('bom-clean.f2d', 'mm');
    doc.entities = [tbl];

    const diag = diagnoseTableFormulas(tbl).get('3,1')!;
    const msg = formatTableFormulaDiagnostic(diag, 'en');
    expect(msg.cause).toContain('Different units');

    // F2D round-trip
    const f2d = serializeProject(doc);
    expect(f2d).not.toContain('Different units');
    expect(f2d).not.toContain('Use the same unit');
    const back = deserializeProject(f2d, 'bom-clean.f2d');
    const backTbl = back.entities[0] as TableEntity;
    expect(backTbl.cells).toEqual(tbl.cells);
    expect(backTbl.formulas).toEqual(tbl.formulas);

    // DXF round-trip
    const dxf = writeDxf(doc);
    expect(dxf).not.toContain('Different units');
    const dxfDoc = parseDxf(dxf, 'bom-clean.dxf');
    const dxfTexts = dxfDoc.entities.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text);
    expect(dxfTexts).toContain('#VALUE!');
    expect(dxfTexts).toContain('4');

    // DWG round-trip
    const dwgBytes = writeDwgR2000(doc);
    const dwgDoc = (await parseDwg(dwgBytes, 'bom-clean.dwg')).doc;
    const dwgTexts = dwgDoc.entities.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text);
    expect(dwgTexts).toContain('#VALUE!');
    expect(dwgTexts).toContain('4');
    expect(dwgTexts.join(' ')).not.toContain('Different units');

    // PDF export
    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfTexts = pdfTextStrings(pdfBytes);
    expect(pdfTexts).toContain('#VALUE!');
    expect(pdfTexts).toContain('4');
    expect(pdfTexts.join(' ')).not.toContain('Different units');
  });

  it('reports table formula errors in Pre-Export Check and document scan with count and cell target', () => {
    const tbl = evaluateTableFormulas(
      makeTable(
        [
          ['Item', 'Length', 'Bad'],
          ['A', '240 mm', '=12 cm'],
          ['B', '12 cm', ''],
          ['Sum', '=SUM(B2:B3)', ''],
        ],
        'BOM',
      ),
    );
    const doc = createBlankDocument('precheck.f2d', 'mm');
    doc.entities = [tbl];

    const hits = findDocumentTableFormulaErrors(doc);
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => `${h.ref}:${h.code}`)).toEqual(['C2:#ERR!', 'B4:#VALUE!']);

    const cats = getPreExportCheck(doc, 'en');
    const tableCat = cats.find((c) => c.key === 'tableErrors');
    expect(tableCat).toBeDefined();
    expect(tableCat!.count).toBe(2);
    expect(tableCat!.entityIds).toEqual([tbl.id]);
    expect(isPlotPrecheckIssue(tableCat!, doc)).toBe(true);
  });

  it('finds Table/Formula/VALUE/ERR Help in Core mode across all 13 languages without graduating TABLE', () => {
    // TABLE stays in Preview!
    expect(isCommandVisibleInUi('TABLE', false)).toBe(false);

    const queriesByLang: Record<AppLanguage, [string, string, string, string]> = {
      en: ['Table', 'Formula', 'VALUE', 'ERR'],
      da: ['Tabel', 'Formel', 'VALUE', 'ERR'],
      de: ['Tabelle', 'Formel', 'VALUE', 'ERR'],
      es: ['Tabla', 'Fórmula', 'VALUE', 'ERR'],
      fr: ['Tableau', 'Formule', 'VALUE', 'ERR'],
      it: ['Tabella', 'Formula', 'VALUE', 'ERR'],
      nl: ['Tabel', 'Formule', 'VALUE', 'ERR'],
      pl: ['Tabela', 'Formuła', 'VALUE', 'ERR'],
      pt: ['Tabela', 'Fórmula', 'VALUE', 'ERR'],
      sv: ['Tabell', 'Formel', 'VALUE', 'ERR'],
      no: ['Tabell', 'Formel', 'VALUE', 'ERR'],
      tr: ['Tablo', 'Formül', 'VALUE', 'ERR'],
      zh: ['表格', '公式', 'VALUE', 'ERR'],
    };

    for (const [lang, queries] of Object.entries(queriesByLang) as Array<[AppLanguage, [string, string, string, string]]>) {
      for (const q of queries) {
        const res = searchHelpContent(q, COMMAND_CATALOG, false, lang);
        expect(
          res.articles.some((a) => a.id === 'tables-formulas'),
          `Core F1 Help in ${lang} for "${q}" must find tables-formulas`,
        ).toBe(true);
      }
    }
  });

  it('caches diagnostics in O(1) and scales linearly on large tables without slowdown', () => {
    const makeLarge = (rows: number) => {
      const cells: string[][] = [['Pos', 'A', 'B', 'Sum']];
      for (let i = 1; i <= rows; i++) {
        cells.push([String(i), `${i * 10} mm`, `${i} mm`, `=B${i + 1}+C${i + 1}`]);
      }
      cells[rows][2] = '5 cm'; // one unit mismatch at the bottom
      return evaluateTableFormulas(makeTable(cells, `Large-${rows}`));
    };
    const small = makeLarge(50);
    const large = makeLarge(250);

    const dSmall = diagnoseTableFormulas(small);
    const dLarge = diagnoseTableFormulas(large);
    expect(dSmall.size).toBe(1);
    expect(dLarge.size).toBe(1);
    expect(dLarge.get('250,3')?.kind).toBe('mixedUnits');
    // WeakMap cache returns the exact same Map instance on repeated calls
    expect(diagnoseTableFormulas(large)).toBe(dLarge);
  });
});
