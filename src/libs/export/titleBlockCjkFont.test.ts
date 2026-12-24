import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { titleBlockLabels } from '@core/paperSheet';
import { exportDocumentToPdf, exportMultiLayoutPdf } from '@export/index';
import { buildBatchPdfExport, type BatchPdfConfig } from './batchFileOps';
import { getLoadedCjkPdfFont, setCjkPdfFontBytes } from './cjkPdfFont';
import { checkPdfCjkText } from './multiPagePdf';
import { createSheetSetProject, publishSheetSetToPdf } from './sheetSetOps';

// Desk2D's title block follows the UI language. In Chinese its labels need the bundled CJK font even when the
// drawing itself is Latin; without it the labels refer to a font that most recipients do not have.
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

function latinDoc(): CadDocument {
  const doc = createBlankDocument('Bracket', 'mm');
  doc.entities.push({ ...base, id: 't', type: 'text', position: { x: 10, y: 50 }, text: 'Bracket 1:20 ÆØÅ', height: 5, rotation: 0, align: 'left' } as never);
  doc.entities.push({ ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 40 } } as never);
  return doc;
}

/** Every PDF path that prints Desk2D's title block: plot, Publish, batch (merged and ZIP), sheet set and package. */
function allPaths(doc: CadDocument, lang: 'zh' | 'en' | 'da'): Array<[string, Uint8Array]> {
  const layout = doc.layouts[0];
  expect(layout.showTitleBlock).toBe(true);
  const tab = { tabId: 't1', doc, sourceFileName: 'Bracket.dxf' };
  const batch: BatchPdfConfig = {
    paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true, includeLayers: false,
    pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false, lang,
  };
  return [
    ['plot', exportDocumentToPdf(doc, layout, { lang })],
    ['publish', exportMultiLayoutPdf(doc, [layout.id], { lang })],
    ['batch', buildBatchPdfExport([tab], 'merged', batch).bytes],
    ['batch-zip', buildBatchPdfExport([tab], 'zip', batch).bytes],
    ['sheet set', publishSheetSetToPdf(createSheetSetProject('Set', [{ doc, fileName: 'Bracket.dxf' }]), { lang })],
    ['package', exportMultiLayoutPdf(doc, [layout.id], { includeLayers: true, title: 'Bracket', lang })],
  ];
}

describe('title block labels and the CJK PDF font', () => {
  beforeEach(() => setCjkPdfFontBytes(null));
  afterAll(() => setCjkPdfFontBytes(null));

  it('loads the font for a Latin drawing when the title block is printed in Chinese, and embeds the labels', async () => {
    await loadAppLanguage('zh');
    const L = titleBlockLabels('zh');
    expect(L.title).toBe('图纸名称');
    const doc = latinDoc();
    const check = await checkPdfCjkText([doc], { lang: 'zh' });
    expect(check).toEqual({ ok: true, fontUnavailable: false, texts: [] });
    expect(getLoadedCjkPdfFont()).not.toBeNull();
    for (const [path, bytes] of allPaths(doc, 'zh')) {
      const pdf = latin1(bytes);
      if (path === 'batch-zip') {
        // Stored (uncompressed) ZIP entries keep the PDF bytes readable.
        expect(pdf, path).toContain('/CIDFontType0C');
        continue;
      }
      expect(pdf, path).toContain('/CIDFontType0C');
      expect(pdf, path).toMatch(/\/F7 [\d.]+ Tf/);
      // No label depends on the reader's own Chinese font (STSong-Light).
      expect(pdf, path).not.toMatch(/\/F5 [\d.]+ Tf/);
    }
  });

  it('never loads the font for a Latin drawing in a Latin language, and the PDF does not change', async () => {
    await loadAppLanguage('da');
    for (const lang of ['en', 'da'] as const) {
      const doc = latinDoc();
      const before = allPaths(doc, lang).map(([, b]) => Array.from(b));
      expect(await checkPdfCjkText([doc], { lang })).toEqual({ ok: true, fontUnavailable: false, texts: [] });
      expect(getLoadedCjkPdfFont(), lang).toBeNull();
      const after = allPaths(doc, lang);
      after.forEach(([path, b], i) => {
        if (path !== 'batch-zip') expect(Array.from(b), `${lang} ${path}`).toEqual(before[i]);
        expect(latin1(b), `${lang} ${path}`).not.toContain('/CIDFontType0C');
      });
    }
  });
});
