// One number per physical sheet across materials, drawing titles, tabs and DXF files.

import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadUnit, type PolylineEntity } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { parseDxf, writeDxf } from '@dxf/index';
import { pt } from '@geom/index';
import { buildSheetLocalExportDocument, nestParts2D, type NestResult } from './nestingEngine';
import { formatSheetNumberList } from './nestSheetOverview';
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

describe('nesting-tal-finpuds-01 A · one number per physical sheet everywhere', () => {
  it('formats sheet number lists as ranges', () => {
    expect(formatSheetNumberList([1, 2, 3, 4])).toBe('1–4');
    expect(formatSheetNumberList([6, 7, 9])).toBe('6–7, 9');
    expect(formatSheetNumberList([5])).toBe('5');
    expect(formatSheetNumberList([3, 1, 2, 8])).toBe('1–3, 8');
  });

  for (const units of ['mm', 'in'] as const) {
    it(`tabs, drawing and DXF agree with two materials and 9 sheets (${units})`, async () => {
      await loadAppLanguage('da');
      const res = twoMaterialNest(units);
      expect(res.sheetsUsed).toBe(9);
      expect(res.sheets.map((s) => s.material)).toEqual([...Array(5).fill('STEEL_3MM'), ...Array(4).fill('ALU_5MM')]);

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
      expect(twoMaterialNest(units).sheets.map(s => s.sheetIndex)).toEqual(res.sheets.map(s => s.sheetIndex));
    });
  }
});
