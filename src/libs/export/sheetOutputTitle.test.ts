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
    for (const name of ['Layout 1 (A3)', 'Ark 1 (A3)']) {
      expect(resolveSheetTitle({ ...sheet, name, autoName: false }, 'Drawing1')).toBe(name);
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

function infoTitle(bytes: Uint8Array) {
  const pdf = raw(bytes);
  const info = /\/Info (\d+) 0 R/.exec(pdf)?.[1];
  return info && pdf.split('\n' + info + ' 0 obj\n')[1]?.split('endobj')[0].match(/\/Title (.*) >>/)?.[1];
}

describe('PDF document properties', () => {
  it.each([false, true])('uses the printed sheets, independent of file name and bookmarks (PDF/A %s)', pdfA => {
    const doc = drawing();
    const plot = exportDocumentToPdf(doc, { ...doc.layouts[0], title: 'Old', autoTitle: 'Old' }, { pdfA });
    const publish = exportMultiLayoutPdf(doc, ['s1'], { pdfA });
    const multiple = exportMultiLayoutPdf(doc, ['s1', 's0'], { pdfA });
    const batch = (docs: typeof doc[]) => buildBatchPdfExport(docs.map(doc => ({ doc })), 'merged',
      { ...BATCH_PDF_DEFAULTS, archiveBaseName: 'Collection', pdfA }).bytes;
    const one = { ...doc, layouts: [doc.layouts[1]] };
    for (const [bytes, title] of [
      [plot, 'Plan'], [publish, 'Nordfacade'], [multiple, 'Montage'],
      [batch([one]), 'Nordfacade'], [batch([doc]), 'Montage'], [batch([one, drawing()]), 'Collection'],
    ] as const) {
      expect(infoTitle(bytes)).toBe('(' + title + ')');
      if (pdfA) expect(raw(bytes)).toContain('xml:lang="x-default">' + title + '</rdf:li>');
    }
  });

  it('encodes Unicode and escapes XML and PDF syntax independently', () => {
    const doc = drawing();
    doc.layouts[0].title = 'Ø & <';
    const bytes = exportMultiLayoutPdf(doc, ['s0'], { pdfA: true });
    expect(infoTitle(bytes)).toBe('<FEFF00D8002000260020003C>');
    expect(new TextDecoder().decode(bytes)).toContain('Ø &amp; &lt;');
    expect(infoTitle(exportDocumentToPdf(doc, { ...doc.layouts[0], title: 'A (B)' }))).toBe('(A \\(B\\))');
  });
});

describe('titles and names are independent', () => {
  it('keeps paper fields bound to the backing sheet even with a translated model footer', () => {
    const doc = drawing();
    const sheet = doc.layouts[0];
    sheet.paperEntities = [{
      ...makeBaseProps(doc), type: 'text', text: 'Old', position: { x: 25, y: 120 }, height: 4, rotation: 0, align: 'left',
      fieldExpr: 'SHEET=%<\\AcVar Layout>% FILE=%<\\AcVar Filename>%',
    }];
    const pdf = exportDocumentToPdf(doc, sheet, { sheetName: 'Modell' });
    expect(raw(pdf).match(/SHEET=.*?(?=\) Tj)/)?.[0]).toBe('SHEET=Plan FILE=Montage');
    expect(raw(pdf)).toContain('/Title (Modell) /Parent');
    expect(titles(pdf)).toEqual(['Plan']);
    expect(infoTitle(pdf)).toBe('(Plan)');
  });

  it.each(['Montage', 'Desk2D Drawing', 'Plan', 'Nordfacade'])('preserves the explicit title "%s" after renaming', title => {
    const doc = drawing();
    doc.layouts = [{ ...doc.layouts[0], name: 'Detail', title }];
    const before = structuredClone(doc);
    for (const pdf of [
      exportDocumentToPdf(doc, doc.layouts[0]), exportMultiLayoutPdf(doc),
      buildBatchPdfExport([{ doc }], 'merged', BATCH_PDF_DEFAULTS).bytes,
    ]) {
      expect(titles(pdf)).toEqual([title]);
      expect(infoTitle(pdf)).toBe('(' + title + ')');
    }
    expect(doc).toEqual(before);
  });
});
