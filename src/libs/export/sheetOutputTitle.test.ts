import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trBi } from '@core/i18n';
import { nextSheetName, resolveSheetTitle, titleBlockTexts } from '@core/paperSheet';
import { BATCH_PDF_DEFAULTS, buildBatchPdfExport } from './batchFileOps';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';

function drawing(units: 'mm' | 'in' = 'mm') {
  const doc = createBlankDocument('Montage', units);
  doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 0, y: 0 }, radius: 2 });
  doc.layouts = ['Plan', 'Plan', 'Snit'].map((name, i) => ({
    ...doc.layouts[0], id: 's' + i, name, title: i === 1 ? 'Nordfacade' : '', showTitleBlock: true,
  }));
  return doc;
}

const raw = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);
// The bold title cell, not a match in a bookmark, footer or document property.
const titles = (bytes: Uint8Array) => [...raw(bytes).matchAll(/BT \/F2 13 Tf .*? Tm \((.*?)\) Tj/g)].map(m => m[1]);

describe('one title per sheet', () => {
  it.each(['mm', 'in'] as const)('uses the same title on canvas, in plot preview and on printed pages (%s)', async units => {
    const doc = drawing(units);
    for (const lang of ['da', 'de', 'en'] as const) {
      await loadAppLanguage(lang);
      const expected = ['Plan', 'Nordfacade', 'Snit'];
      for (const [i, sheet] of doc.layouts.entries()) {
        const cfg = sheet.title ? sheet : { ...sheet, title: sheet.name, autoTitle: sheet.name };
        for (const layout of [sheet, cfg]) {
          expect(titleBlockTexts(doc, layout, 800, '', lang).find(t => t.role === 'title')?.text).toBe(expected[i]);
        }
        expect(titles(exportDocumentToPdf(doc, cfg, { lang }))).toEqual([expected[i]]);
      }
      expect(titles(exportMultiLayoutPdf(doc, undefined, { lang }))).toEqual(expected);
      expect(titles(buildBatchPdfExport([{ doc }], 'merged', { ...BATCH_PDF_DEFAULTS, lang }).bytes)).toEqual(expected);
    }
  });

  it('recognises automatic sheet names even after a language change', async () => {
    const sheet = createBlankDocument('Drawing1', 'in').layouts[0];
    expect(resolveSheetTitle(sheet, 'Drawing1')).toBe('Drawing1');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const name = nextSheetName([], trBi('Sheet', 'Ark', lang), sheet.paperSize);
      expect(resolveSheetTitle({ ...sheet, name }, 'Drawing1'), name).toBe('Drawing1');
    }
    expect(resolveSheetTitle({ ...sheet, name: 'Plan 1 (North)' }, 'Drawing1')).toBe('Plan 1 (North)');
  });

  it('uses the name of each drawing for its automatic sheets, including a new unsaved drawing', () => {
    const tabs = ['Drawing1', 'Drawing2'].map(name => {
      const doc = drawing();
      doc.name = name;
      doc.layouts = [{ ...doc.layouts[0], name: 'Layout 1 (A3)', title: 'Previous', autoTitle: 'Previous' }];
      return { doc };
    });
    expect(titles(buildBatchPdfExport(tabs, 'merged', BATCH_PDF_DEFAULTS).bytes)).toEqual(['Drawing1', 'Drawing2']);
  });
});
