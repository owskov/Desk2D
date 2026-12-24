import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument } from '@core/index';

// The browser app is offline the first time a CJK drawing is exported: the font cannot be fetched.
vi.mock('./cjkPdfFont', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cjkPdfFont')>()),
  loadCjkPdfFont: vi.fn(async () => null),
}));

const { checkPdfCjkText } = await import('./multiPagePdf');
const { exportDocumentToPdf } = await import('./pdfExporter');

describe('CJK PDF font unavailable (offline first use)', () => {
  it('reports every CJK text before export and still exports with the referenced fonts', async () => {
    const doc = createBlankDocument('图纸', 'mm');
    doc.entities.push({ layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, id: 't', type: 'text', position: { x: 0, y: 0 }, text: '混凝土 C30', height: 5, rotation: 0, align: 'left' } as never);
    const check = await checkPdfCjkText([doc]);
    expect(check.ok).toBe(false);
    expect(check.fontUnavailable).toBe(true);
    expect(check.texts.map((t) => t.text).sort()).toEqual(['图纸', '混凝土 C30'].sort());
    const pdf = Array.from(exportDocumentToPdf(doc, doc.layouts[0]), (b) => String.fromCharCode(b)).join('');
    expect(pdf).not.toContain('/F7');
    expect(pdf).toContain('/BaseFont /STSong-Light');
  });
});
