import { describe, expect, it } from 'vitest';
import { buildPdf, MM_TO_PT } from '../../test-support/planPdf';
import { detectDrawingScale, detectPdfPageScale, importPdfToCadDocument } from './pdfImporter';

describe('paper-specific PDF scales', () => {
  it.each(['ON', 'at', '@'])('uses the actual page in either list order with %s', async (word) => {
    const a1 = `1:50 ${word} A1`;
    const a3 = `1:100 ${word} A3`;
    for (const list of [[a1, a3], [a3, a1]]) {
      const content = `0 0 m ${40 * MM_TO_PT} 0 l S\nBT /F1 12 Tf 40 60 Td (SCALE ${list.join(' / ')}) Tj ET`;
      const pdf = buildPdf([
        { content, width: 420 * MM_TO_PT, height: 297 * MM_TO_PT },
        { content, width: 594 * MM_TO_PT, height: 841 * MM_TO_PT },
      ]);
      for (const [page, factor] of [[1, 100], [2, 50]]) {
        const guess = await detectPdfPageScale(pdf, page);
        expect(guess).toMatchObject({ status: 'found', suggestion: factor, found: [factor] });
        const { doc } = await importPdfToCadDocument(pdf, 'line.pdf', { pages: [page], scaleFactor: guess.suggestion });
        const lines = doc.entities.filter((e) => e.type === 'line');
        expect(lines).toHaveLength(1);
        expect(lines[0].p2.x - lines[0].p1.x).toBeCloseTo(40 * factor, 3);
      }
      expect(await detectPdfPageScale(pdf, [1, 2])).toMatchObject({ status: 'several', suggestion: 1 });
    }
  });

  it.each([
    ['SCALE 1:50 ON A1 / 1:100 at A2', 'several'],
    ['SCALE 1:50 ON A5 / 1:100 at A6', 'several'],
    ['SCALE 1:50 On A3 / 1:100 AT A3', 'several'],
    ['SCALE 1:50 at A3 / 1:100', 'several'],
    ['SCALE 1:50 on A1', 'uncertain'],
    ['1:50 at A3', 'uncertain'],
  ])('requires a choice for %s on A3', (label, status) => {
    expect(detectDrawingScale([label], { width: 420, height: 297 })).toMatchObject({ status, suggestion: 1 });
  });

  it('distinguishes paper suffixes from clock times and other text', () => {
    const page = { width: 914.4, height: 609.6 };
    expect(detectDrawingScale(['SCALE 1:50 at Letter / 1:100 oN (Arch-D)'], page).suggestion).toBe(100);
    expect(detectDrawingScale(['Printed at 1:50 on A1'], page).status).toBe('none');
    expect(detectDrawingScale(['SCALE 1:50 on site'], page).suggestion).toBe(50);
  });
});
