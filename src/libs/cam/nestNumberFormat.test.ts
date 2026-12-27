// Numbers in 2D Nesting (nesting-tal-finpuds-01 C): utilization and the preview's sheet title and sizes use the
// language's decimal mark, and the PDF sheet pages say "1 part" in the singular in all 13 languages.

import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type PolylineEntity } from '@core/index';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi } from '@core/i18n';
import { pt } from '@geom/index';
import { nestParts2D } from './nestingEngine';
import { buildNestOverviewPdf, nestPartCountText } from './nestOverviewPdf';
import { layoutNestSheetTitle } from './nestSheetTitle';

function rect(doc: CadDocument, w: number, h: number): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer: '0',
    closed: true,
    vertices: [pt(0, 0), pt(w, 0), pt(w, h), pt(0, h)],
  };
  doc.entities.push(ent);
  return ent;
}

const sheet = { sheetIndex: 0, width: 1000.5, height: 600.25, placedCount: 4, utilizationPct: 77.74 };

describe('nesting-tal-finpuds-01 C · decimal mark and singular part count', () => {
  it('sheet titles use a decimal comma in comma languages and a point in English', async () => {
    await loadAppLanguage('da');
    const da = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: false, lang: 'da', maxWidth: 1e9 });
    expect(da.text).toContain('77,7%');
    expect(da.text).toContain('1000,5×600,3');
    expect(da.text).not.toMatch(/\d\.\d/);
    const daCompact = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: false, lang: 'da', includeDimensions: false, maxWidth: 1e9 });
    expect(daCompact.text).toContain('77,7%');
    const en = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: false, lang: 'en', maxWidth: 1e9 });
    expect(en.text).toContain('77.7%');
    expect(en.text).toContain('1000.5×600.3');
    const rem = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: true, lang: 'da', maxWidth: 1e9 });
    expect(rem.text).toContain('77,7');
  });

  it('PDF sheet pages say 1 part in the singular in all 13 languages', async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const one = nestPartCountText(1, lang);
      const many = nestPartCountText(4, lang);
      expect(one, lang).toBe(`1 ${trUi('part', lang, 'nestOverview')}`);
      expect(many, lang).toBe(`4 ${trUi('parts', lang)}`);
      // Turkish and Chinese use the same word after a number.
      if (lang !== 'zh' && lang !== 'tr') expect(one.slice(2), `${lang} singular differs from plural`).not.toBe(many.slice(2));
    }
    expect(nestPartCountText(1, 'da')).toBe('1 emne');
    expect(nestPartCountText(1, 'de')).toBe('1 Teil');

    // A sheet with one part: its PDF page header says "1 emne", never "1 emner".
    const doc = createBlankDocument('one_part', 'mm');
    const big = rect(doc, 400, 300);
    const res = nestParts2D(doc, [big.id], { sheetWidth: 500, sheetHeight: 400, spacing: 5, sheetMargin: 5, quantities: { [big.id]: 2 }, quality: 'fast' });
    expect(res.sheets.map((s) => s.placedCount)).toEqual([1, 1]);
    const pdf = new TextDecoder('latin1').decode(buildNestOverviewPdf(res, { docName: 'one.f2d', units: 'mm', lang: 'da' }));
    expect(pdf).toContain('  \\267  1 emne  \\267  ');
    expect(pdf).not.toContain('1 emner');
  });
});
