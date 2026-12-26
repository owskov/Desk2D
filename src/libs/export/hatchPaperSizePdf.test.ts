import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadUnit, type LayoutConfig } from '@core/index';
import { hatchPaperToDrawing, hatchScaleForSize } from '@core/hatchSize';
import { exportDocumentToPdf } from './pdfExporter';

// skravering-maal-i-mm-01: a size typed "on paper" in the hatch settings is the size the PDF prints. A 10 × 8 m room in
// a metre drawing, hatched at the scale that gives 2.5 mm on paper at 1:200, prints lines 2.5 mm apart at 1:200.
function roomWithHatch(units: CadUnit, w: number, h: number, scale: number): CadDocument {
  const doc = createBlankDocument(`room-${units}`, units);
  const loop = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  // Angle -45 turns ANSI31's 45° lines horizontal, so the spacing is the distance between their y values.
  doc.entities = [{ ...makeBaseProps(doc), type: 'hatch', loops: [loop], pattern: 'ANSI31', scale, angle: -45 }];
  return doc;
}

/** Distances in mm on paper between the horizontal lines drawn in the PDF. */
function printedGapsMm(doc: CadDocument, denom: number): number[] {
  const layout = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3', orientation: 'landscape', scale: denom } as LayoutConfig;
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).join('\n');
  const ys = new Set<number>();
  for (const m of streams.matchAll(/(-?[\d.]+) (-?[\d.]+) m\s+(-?[\d.]+) (-?[\d.]+) l/g)) {
    const [x1, y1, x2, y2] = m.slice(1).map(Number);
    if (Math.abs(y1 - y2) < 1e-3 && Math.abs(x2 - x1) > 5) ys.add(Math.round(y1 * 100) / 100);
  }
  const sorted = [...ys].sort((a, b) => a - b);
  return sorted.slice(1).map((y, i) => ((y - sorted[i]) * 25.4) / 72);
}

describe('hatch size on paper matches the PDF (skravering-maal-i-mm-01)', () => {
  it('2.5 mm on paper at 1:200 in a metre drawing prints 2.5 mm apart', () => {
    const scale = hatchScaleForSize('ANSI31', hatchPaperToDrawing(2.5, 200, 'm'))!;
    expect(scale).toBeCloseTo(0.1, 12);
    const gaps = printedGapsMm(roomWithHatch('m', 10, 8, scale), 200);
    expect(gaps.length).toBeGreaterThan(10);
    // The room's own outline is not drawn (the hatch only), so every gap is a line gap.
    for (const g of gaps) expect(g).toBeCloseTo(2.5, 1);
  });

  it('the K3 case: scale 0.15 printed 3.75 mm apart, the scale for 3 mm prints 3 mm', () => {
    const k3 = printedGapsMm(roomWithHatch('m', 10, 8, 0.15), 200);
    expect(k3.length).toBeGreaterThan(8);
    for (const g of k3) expect(g).toBeCloseTo(3.75, 1);
    const three = hatchScaleForSize('ANSI31', hatchPaperToDrawing(3, 200, 'm'))!;
    const gaps3 = printedGapsMm(roomWithHatch('m', 10, 8, three), 200);
    expect(gaps3.length).toBeGreaterThan(10);
    for (const g of gaps3) expect(g).toBeCloseTo(3, 1);
  });

  it('1/8 inch on paper at 1:48 in a foot drawing prints 1/8 inch apart', () => {
    const scale = hatchScaleForSize('ANSI31', hatchPaperToDrawing(0.125, 48, 'ft'))!;
    const gaps = printedGapsMm(roomWithHatch('ft', 30, 20, scale), 48);
    expect(gaps.length).toBeGreaterThan(10);
    for (const g of gaps) expect(g).toBeCloseTo(3.175, 1);
  });
});
