import { describe, expect, it } from 'vitest';
import { buildPdf, MM_TO_PT } from '../../test-support/planPdf';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { detectDrawingScale, detectPdfPageScale, importPdfToCadDocument } from './pdfImporter';
import { deserializeProject, serializeProject } from './projectIO';

describe('PDF scale followed by a dimension', () => {
  it('imports a 40 mm line at 1:50 and respects a manual override', async () => {
    const pdf = buildPdf([{
      content: '0 0 m ' + 40 * MM_TO_PT + ' 0 l S\nBT /F1 12 Tf 40 60 Td (SCALE 1:50 200 mm) Tj ET',
    }]);
    const guess = await detectPdfPageScale(pdf, 1);
    expect(guess).toMatchObject({ status: 'found', suggestion: 50, found: [50] });
    for (const [scaleFactor, length] of [[guess.suggestion, 2000], [25, 1000]]) {
      const { doc } = await importPdfToCadDocument(pdf, 'line.pdf', { scaleFactor });
      for (const drawing of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
        const lines = drawing.entities.filter((e) => e.type === 'line');
        expect(lines).toHaveLength(1);
        const { p1, p2 } = lines[0];
        expect(Math.hypot(p2.x - p1.x, p2.y - p1.y)).toBeCloseTo(length, 3);
      }
    }
  });

  it.each([
    ['50 200mm', 50], ['50\u202f200\u00a0MM', 50], ['50 200,5 cm', 50], ['50 200.5 m', 50],
    ['2 500 200 mm', 2500], ['2.500 200 mm', 2500], ['2,5 200 mm', 2.5],
    ['50 200', 50200], ['50 200 material', 50200], ['50 200 mm 100%', 50],
  ] as const)('reads 1:%s without absorbing the dimension', (text, n) => {
    expect(detectDrawingScale(['SCALE 1:' + text])).toEqual({ status: 'found', suggestion: n, found: [n] });
  });

  it('still requires confirmation for an unlabelled ratio or competing scales', () => {
    expect(detectDrawingScale(['1:50 200 mm'])).toEqual({ status: 'uncertain', suggestion: 1, found: [50] });
    expect(detectDrawingScale(['SCALE 1:50 200 mm / 1:100 300 mm']))
      .toEqual({ status: 'several', suggestion: 1, found: [50, 100] });
  });
});
