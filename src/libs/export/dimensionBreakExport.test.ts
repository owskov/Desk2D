import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type DimensionEntity, type LineEntity } from '@core/index';
import { exportDocumentToSvg } from './svgExporter';
import { exportDocumentToPdf } from './pdfExporter';
import { importPdfToCadDocument } from './pdfImporter';

function drawing(broken: boolean): CadDocument {
  const doc = createBlankDocument('Dimension crossings', 'mm');
  const base = { layer: '0', color: '#008800', linetype: 'BYLAYER' as const, lineweight: 0.25, ltscale: 1 };
  const dim: DimensionEntity = {
    ...base, id: 'dim', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
    p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 30 },
    ...(broken ? { breaks: [{ x: 50, y: 30 }] } : {}),
  };
  doc.entities = [dim, { ...base, id: 'crossing', type: 'line', p1: { x: 50, y: 20 }, p2: { x: 50, y: 40 } }];
  return doc;
}

describe('DIMBREAK export parity', () => {
  it('SVG has two dimension strokes, a continuous crossing, unchanged arrows and measurement', () => {
    const plain = exportDocumentToSvg(drawing(false), { background: false });
    const broken = exportDocumentToSvg(drawing(true), { background: false });
    const lines = [...broken.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)]
      .map((match) => match.slice(1).map(Number));
    const main = lines.filter(([, y1, , y2]) => y1 === -30 && y2 === -30);
    expect(main).toHaveLength(2);
    expect(main[0][0]).toBe(0);
    expect(main[0][2]).toBeLessThan(50);
    expect(main[1][0]).toBeGreaterThan(50);
    expect(main[1][2]).toBe(100);
    expect(lines).toContainEqual([50, -20, 50, -40]);
    expect(broken.match(/<polygon /g)?.length).toBe(plain.match(/<polygon /g)?.length);
    expect(broken.match(/<text[^>]*>[^<]+<\/text>/g)).toEqual(plain.match(/<text[^>]*>[^<]+<\/text>/g));
    expect(broken).not.toContain('#141820');
  });

  it('vector PDF preserves the empty gap and the complete crossing after reimport', async () => {
    const plainDoc = drawing(false);
    const brokenDoc = drawing(true);
    const plain = await importPdfToCadDocument(exportDocumentToPdf(plainDoc, plainDoc.layouts[0]));
    const broken = await importPdfToCadDocument(exportDocumentToPdf(brokenDoc, brokenDoc.layouts[0]));
    const lines = broken.doc.entities.filter((e): e is LineEntity => e.type === 'line');
    const horizontal = lines.filter((e) => Math.abs(e.p1.y - e.p2.y) < 1e-5 && Math.abs(e.p1.x - e.p2.x) > 1e-3);
    // Exclude the unrelated title-block rule; the split dimension has two collinear pieces.
    const main = horizontal.filter((e) => horizontal.some((other) => other !== e && Math.abs(e.p1.y - other.p1.y) < 1e-5))
      .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
    expect(main).toHaveLength(2);
    const gapStart = Math.max(main[0].p1.x, main[0].p2.x);
    const gapEnd = Math.min(main[1].p1.x, main[1].p2.x);
    expect(gapEnd - gapStart).toBeGreaterThan(0.1);
    const crossingX = (gapStart + gapEnd) / 2;
    const crossing = lines.find((e) => Math.abs(e.p1.x - crossingX) < 1e-3 && Math.abs(e.p2.x - crossingX) < 1e-3);
    expect(crossing).toBeDefined();
    const y = main[0].p1.y;
    expect(Math.min(crossing!.p1.y, crossing!.p2.y)).toBeLessThan(y);
    expect(Math.max(crossing!.p1.y, crossing!.p2.y)).toBeGreaterThan(y);
    const labels = (doc: CadDocument) => doc.entities.flatMap((e) => e.type === 'text' ? [e.text] : []);
    expect(labels(broken.doc)).toEqual(labels(plain.doc));
    expect(broken.vectorCount).toBe(plain.vectorCount + 1);
  });

  it.each([{ x: 50, y: 0 }, { x: 50, y: -1e-8 }])('SVG and PDF keep a quarter arc when a manual break lies at its start: %s', async (point) => {
    const doc = createBlankDocument('Angular start gap', 'mm');
    const base = { layer: '0', color: '#008800', linetype: 'BYLAYER' as const, lineweight: 0.25, ltscale: 1 };
    const dimension: DimensionEntity = { ...base, id: 'angle', type: 'dimension', dimType: 'angular',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, p3: { x: 0, y: 100 }, textPos: { x: 50, y: 0 }, breaks: [point] };
    doc.entities = [dimension];
    const svg = exportDocumentToSvg(doc, { background: false });
    const strokes = [...svg.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)]
      .map((match) => match.slice(1).map(Number));
    expect(strokes.length).toBeLessThan(50);
    for (const [x1, y1, x2, y2] of strokes) {
      expect([x1, y1, x2, y2].every(Number.isFinite)).toBe(true);
      // SVG inverts world Y. The dimension must remain in the first world quadrant.
      expect(Math.min(x1, x2)).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.max(y1, y2)).toBeLessThanOrEqual(1e-6);
    }
    const imported = await importPdfToCadDocument(exportDocumentToPdf(doc, doc.layouts[0]));
    const plainDoc = { ...doc, entities: [{ ...dimension, breaks: undefined }] };
    const plain = await importPdfToCadDocument(exportDocumentToPdf(plainDoc, plainDoc.layouts[0]));
    // A quarter arc uses fewer than 50 stroke pieces; the previous wrap generated a near-full circle.
    expect(imported.vectorCount).toBeLessThan(70);
    expect(imported.vectorCount).toBeGreaterThan(plain.vectorCount - 5);
    const labels = (drawing: CadDocument) => drawing.entities.flatMap((e) => e.type === 'text' ? [e.text] : []);
    expect(labels(imported.doc)).toEqual(labels(plain.doc));
  });
});
