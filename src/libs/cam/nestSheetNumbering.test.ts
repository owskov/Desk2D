// One sheet, one number (nesting-tal-finpuds-01 A): with two materials every physical sheet keeps the same number in the
// overview, tabs, drawing titles, PDF, CSV and DXF file names, identical sheets are shown with their numbers
// ("Sheet 1–4 (identical)"), and nesting again or reading the applied drawing gives the same numbers.

import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadUnit, type PolylineEntity } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { parseDxf, writeDxf } from '@dxf/index';
import { pt } from '@geom/index';
import { buildSheetLocalExportDocument, nestParts2D, type NestResult } from './nestingEngine';
import { buildNestOverviewPdf } from './nestOverviewPdf';
import { buildNestOverviewCsv, buildNestSheetOverview, buildNestSheetOverviewFromDoc, formatSheetNumberList } from './nestSheetOverview';
import { layoutNestSheetTitle } from './nestSheetTitle';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number, layer: string): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
  doc.entities.push(ent);
  return ent;
}

/** Two materials, 9 sheets: STEEL 4 identical + 1 different, ALU 3 identical + 1 different (the UX test's job). */
function twoMaterialNest(units: CadUnit): NestResult {
  const k = units === 'in' ? 1 / 25.4 : 1;
  const doc = createBlankDocument(`numbers_${units}`, units);
  for (const name of ['STEEL_3MM', 'ALU_5MM']) {
    doc.layers.push({ name, color: '#38bdf8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
  }
  const st1 = rect(doc, 0, 0, 450 * k, 260 * k, 'STEEL_3MM');
  const st2 = rect(doc, 600 * k, 0, 320 * k, 200 * k, 'STEEL_3MM');
  const al1 = rect(doc, 0, 400 * k, 460 * k, 250 * k, 'ALU_5MM');
  const al2 = rect(doc, 600 * k, 400 * k, 280 * k, 180 * k, 'ALU_5MM');
  return nestParts2D(doc, [st1.id, st2.id, al1.id, al2.id], {
    sheetWidth: 1000 * k,
    sheetHeight: 600 * k,
    spacing: 5 * k,
    sheetMargin: 10 * k,
    quantities: { [st1.id]: 16, [st2.id]: 3, [al1.id]: 12, [al2.id]: 3 },
    materialGroups: [
      { name: 'STEEL_3MM', partIds: [st1.id, st2.id] },
      { name: 'ALU_5MM', partIds: [al1.id, al2.id] },
    ],
    allowedRotationsDeg: [0],
    drawSheetLabels: true,
    quality: 'fast',
  });
}

const sheetNumbersOf = (rows: ReadonlyArray<{ displaySheetNumbers: number[] }>) =>
  rows.flatMap((r) => r.displaySheetNumbers).sort((a, b) => a - b);

describe('nesting-tal-finpuds-01 A · one number per physical sheet everywhere', () => {
  it('formats sheet number lists as ranges', () => {
    expect(formatSheetNumberList([1, 2, 3, 4])).toBe('1–4');
    expect(formatSheetNumberList([6, 7, 9])).toBe('6–7, 9');
    expect(formatSheetNumberList([5])).toBe('5');
    expect(formatSheetNumberList([3, 1, 2, 8])).toBe('1–3, 8');
  });

  for (const units of ['mm', 'in'] as const) {
    it(`window, drawing, PDF, CSV and DXF agree with two materials and 9 sheets (${units})`, async () => {
      await loadAppLanguage('da');
      const res = twoMaterialNest(units);
      expect(res.sheetsUsed).toBe(9);
      expect(res.sheets.map((s) => s.material)).toEqual([...Array(5).fill('STEEL_3MM'), ...Array(4).fill('ALU_5MM')]);

      // Window: overview rows. Global numbers 1..9, the aluminium sheets are 6..9, groups show their numbers.
      const ov = buildNestSheetOverview(res, { units, lang: 'en' });
      expect(sheetNumbersOf(ov.rows)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(ov.rows.map((r) => r.sheetLabel)).toEqual([
        'Sheet 1–4 (identical)',
        'Sheet 5',
        'Sheet 6–8 (identical)',
        'Sheet 9',
      ]);
      for (const r of ov.rows) {
        expect(r.displaySheetNumbers).toEqual(r.sheetIndices.map((i) => i + 1));
      }
      const ovDa = buildNestSheetOverview(res, { units, lang: 'da' });
      expect(ovDa.rows.map((r) => r.sheetLabel)).toEqual(['Plade 1–4 (ens)', 'Plade 5', 'Plade 6–8 (ens)', 'Plade 9']);

      // Window: tab/title text for each sheet (shared title rule) carries the global number.
      for (const sh of res.sheets) {
        const t = layoutNestSheetTitle({ sheet: sh, units, dimPrec: 1, remnant: false, lang: 'en', includeDimensions: false });
        expect(t.text).toContain(`SHEET ${sh.sheetIndex + 1} `);
      }

      // Drawing: the sheet titles NEST draws.
      const titleTexts = res.addedEntities
        .filter((e) => e.type === 'text' && res.labelEntityIds.includes(e.id))
        .map((e) => (e.type === 'text' ? e.text : ''));
      expect(titleTexts).toHaveLength(9);
      titleTexts.forEach((text, i) => expect(text).toContain(`SHEET ${i + 1} `));

      // Reopened drawing: the overview read back from the applied entities has the same numbers and labels.
      const docOv = buildNestSheetOverviewFromDoc(res.doc, { lang: 'en' });
      expect(docOv.rows.map((r) => r.sheetLabel)).toEqual(ov.rows.map((r) => r.sheetLabel));
      expect(docOv.rows.map((r) => r.displaySheetNumbers)).toEqual(ov.rows.map((r) => r.displaySheetNumbers));

      // PDF: overview table rows and every sheet page header use the same numbers out of 9.
      const pdf = new TextDecoder('latin1').decode(buildNestOverviewPdf(res, { docName: 'numbers.f2d', units, lang: 'en' }));
      for (let n = 1; n <= 9; n++) expect(pdf).toContain(`Sheet ${n} / 9`);
      expect(pdf).not.toContain('Sheet 1 / 4');
      // The PDF writes the en dash as WinAnsi octal 226 and escapes the brackets.
      expect(pdf).toContain('(Sheet 6\\2268 \\(identical\\)) Tj');

      // CSV: first column is the same label.
      const csv = buildNestOverviewCsv(ov, { lang: 'en' });
      for (const r of ov.rows) expect(csv).toContain(`\r\n${r.sheetLabel},`);

      // DXF file names: sheet_6 .. sheet_9 for aluminium, never a second sheet_1.
      const suffixes = res.sheets.map((sh) => buildSheetLocalExportDocument(res.doc, res, sh.sheetIndex)?.suffix);
      expect(suffixes).toEqual(res.sheets.map((sh) => `sheet_${sh.sheetIndex + 1}`));
      expect(new Set(suffixes).size).toBe(9);

      // The optional frame number must still match the file name after the material changes.
      for (const sh of res.sheets) {
        const file = buildSheetLocalExportDocument(res.doc, res, sh.sheetIndex, {
          includeFrames: true, includeSheetNumber: true, lang: 'da',
        })!;
        const reopened = parseDxf(writeDxf(file.exportDoc));
        const labels = reopened.entities.filter(e => e.layer === 'NEST_LABELS' && e.type === 'text');
        expect(labels).toMatchObject([{ text: `${sh.material} · Plade ${sh.sheetIndex + 1}` }]);
        expect(reopened.entities.filter(e => e.layer === sh.material)).toHaveLength(sh.placedCount);
      }

      // Nest again: the same numbers.
      const again = buildNestSheetOverview(twoMaterialNest(units), { units, lang: 'en' });
      expect(again.rows.map((r) => r.sheetLabel)).toEqual(ov.rows.map((r) => r.sheetLabel));
    });
  }
});
