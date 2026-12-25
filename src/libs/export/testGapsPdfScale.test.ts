import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { exportDocumentToPdf } from '@export/index';

// gns-testhuller-01 F11: a sheet printed to PDF at a fixed scale has the paper size and the paper lengths of the
// facit list written before the code was read. 1 mm = 72 / 25.4 pt.
const PT_PER_MM = 72 / 25.4;
const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, layer: '0' } as const;

function plot(lengthMm: number, scale: number, orientation: 'portrait' | 'landscape' = 'portrait') {
  const doc: CadDocument = createBlankDocument('Facit', 'mm');
  doc.entities = [{ ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: lengthMm, y: 0 } }] as CadEntity[];
  const layout = { ...doc.layouts[1], viewports: [], paperEntities: [], showTitleBlock: false, paperSize: 'A4', orientation, scale } as LayoutConfig;
  doc.layouts = [layout];
  const text = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  const box = /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/.exec(text)!;
  const [x0, y0, x1, y1] = box.slice(1, 5).map(Number);
  // The model window is clipped first; every stroke after it belongs to the drawing.
  const clip = /(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(text)!;
  const start = clip.index + clip[0].length;
  const body = text.slice(start, text.indexOf('\nQ', start));
  const xs = [...body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)].map((m) => Number(m[1]));
  return { page: { w: x1 - x0, h: y1 - y0 }, ink: Math.max(...xs) - Math.min(...xs) };
}

describe('F11 PDF at a fixed scale on A4', () => {
  it('the A4 portrait page is 595.276 × 841.890 pt, landscape the other way round', () => {
    const p = plot(100, 1).page;
    expect(p.w).toBeCloseTo(210 * PT_PER_MM, 1);
    expect(p.h).toBeCloseTo(297 * PT_PER_MM, 1);
    const l = plot(100, 1, 'landscape').page;
    expect(l.w).toBeCloseTo(297 * PT_PER_MM, 1);
    expect(l.h).toBeCloseTo(210 * PT_PER_MM, 1);
  });
  it('a 100 mm line prints 283.465 pt long at 1:1', () => {
    expect(plot(100, 1).ink).toBeCloseTo(100 * PT_PER_MM, 1);
  });
  it('a 100 mm line prints 5.669 pt (2 mm) long at 1:50', () => {
    expect(Math.abs(plot(100, 50).ink - 2 * PT_PER_MM)).toBeLessThan(0.02);
  });
  it('a 1000 mm line prints 141.732 pt (50 mm) long at 1:20', () => {
    expect(plot(1000, 20).ink).toBeCloseTo(50 * PT_PER_MM, 1);
  });
});
