import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LayoutConfig } from '@core/index';
import { exportDocumentToPdf } from './pdfExporter';
import { detectPdfPageScale, importPdfToCadDocument } from './pdfImporter';

// pdf-import-side-02: the Material field in Desk2D's title block (titelblok-oplysninger-01) sits right next to the
// scale cell. A sheet printed at 1:50 with a material must still be read back as 1:50 when its PDF is imported, and
// the material must never be taken for a scale.

function sheet(material: string | undefined, layout: Partial<LayoutConfig> = {}): CadDocument {
  const doc = createBlankDocument('Drawing1', 'mm');
  Object.assign(doc.layouts[0], {
    title: 'Flange-160', drawingNumber: 'FL-160', author: 'Anna Lind', revision: 'Rev A', material, scale: 50, ...layout,
  });
  doc.entities.push({ ...makeBaseProps(doc), id: 'w1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 9000, y: 0 } });
  return doc;
}

const MATERIALS = [
  ['no material', undefined],
  ['a short material', 'S235JR, 3 mm'],
  ['a material with a decimal number', 'EN AW-5754 H111, 1.5 mm'],
  ['a material with an uncommon ratio', 'Mortar 1:3, 10 mm'],
  ['a long material that wraps', 'Stainless steel 1.4301 (AISI 304), brushed grain 240, 2 mm, laser cut'],
] as const;

describe('a Desk2D sheet with a material in its title block', () => {
  it.each([
    ['A3 landscape', { paperSize: 'A3', orientation: 'landscape' }],
    ['A4 portrait', { paperSize: 'A4', orientation: 'portrait' }],
  ] as const)('%s: the scale 1:50 is found and the material is not taken for a scale', async (_, paper) => {
    for (const [label, material] of MATERIALS) {
      const doc = sheet(material, paper);
      const pdf = exportDocumentToPdf(doc, doc.layouts[0]);
      const guess = await detectPdfPageScale(pdf, 1);
      expect({ label, status: guess.status, suggestion: guess.suggestion, found: guess.found }).toEqual({ label, status: 'found', suggestion: 50, found: [50] });
      if (material) {
        const res = await importPdfToCadDocument(pdf, 'sheet.pdf', { pages: [1], scaleFactor: guess.suggestion });
        const words = res.doc.entities.flatMap((e) => (e.type === 'text' || e.type === 'mtext' ? [e.text] : [])).join(' ');
        expect(words).toContain(material.split(/[ ,]/)[0]);
        // The 9000 mm wall printed at 1:50 comes back at its real length.
        const lengths = res.doc.entities.flatMap((e) => (e.type === 'line' ? [Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y)] : []));
        expect(lengths.some((len) => Math.abs(len - 9000) < 1), label).toBe(true);
      }
    }
  });

  it('the labelled scale wins over a common mixing ratio in the material', async () => {
    const doc = sheet('Concrete mix 1:2, C25/30');
    const guess = await detectPdfPageScale(exportDocumentToPdf(doc, doc.layouts[0]), 1);
    expect(guess).toMatchObject({ status: 'found', suggestion: 50, found: [50] });
  });
});

describe('labelled scales in translated PDF text', () => {
  it.each([
    ['Målestok 1:40', 'Fald 1:50'],
    ['Maßstab 1:40', 'Gefälle 1:50'],
    ['Escala 1:40', 'Pendiente 1:50'],
    ['Échelle 1:40', 'Pente 1:50'],
    ['比例尺 1:40', '坡度 1:50'],
  ])('reads %s from the actual exported page', async (scale, grade) => {
    const doc = createBlankDocument('Drawing1', 'mm');
    for (const [i, text] of [scale, grade].entries()) {
      doc.entities.push({ ...makeBaseProps(doc), id: 'label-' + i, type: 'text', text,
        position: { x: 0, y: i * 10 }, height: 3, rotation: 0, align: 'left' });
    }
    const pdf = exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 1, showTitleBlock: false });
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'found', suggestion: 40, found: [40] });
  });
});
