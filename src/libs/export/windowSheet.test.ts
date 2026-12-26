import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadUnit, type LayoutConfig } from '@core/index';
import { checkSheetFit, sheetFreeAreaMm, windowSheetViewport } from './sheetFit';

// pdf-vindue-ark: a window picked in the PDF dialog becomes the sheet's viewport, and the fit warning counts only what is cut.

function drawing(units: CadUnit, rects: Array<[number, number, number, number]>): CadDocument {
  const doc = createBlankDocument('Window', units);
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
  doc.entities = rects.flatMap(([x0, y0, x1, y1], r) => {
    const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return pts.map(([x, y], i) => {
      const [x2, y2] = pts[(i + 1) % 4];
      return { ...base, id: `r${r}l${i}`, type: 'line', p1: { x, y }, p2: { x: x2, y: y2 } };
    });
  }) as CadDocument['entities'];
  return doc;
}
const sheet = (over: Partial<LayoutConfig> = {}) =>
  ({ paperSize: 'A4', orientation: 'portrait', showTitleBlock: false, pageMargin: 'standard', scale: 1, tiledPrint: false, viewports: undefined, ...over }) as const;
const win = (minX: number, minY: number, maxX: number, maxY: number) => ({ kind: 'window' as const, box: { minX, minY, maxX, maxY } });

describe('pdf-vindue-ark: fit warning for a picked window', () => {
  // Base plate beside a tall 30 x 240 detail; the window round the detail is 70 x 274.8 mm, A4 without title block has 274.2 mm.
  const doc = drawing('mm', [[0, 0, 300, 120], [340, 0, 370, 240]]);

  it('says nothing when only empty window edges fall off the sheet', () => {
    expect(sheetFreeAreaMm(sheet()).height).toBeLessThan(274.8);
    expect(checkSheetFit(doc, sheet(), undefined, win(320, -17.4, 390, 257.4))).toBeNull();
  });

  it('warns when something inside the window is cut, measured round the window centre like the PDF', () => {
    const issue = checkSheetFit(doc, sheet(), undefined, win(-10, -10, 390, 130));
    expect(issue?.needMm.width).toBeCloseTo(380, 6);
    // Off-centre content: the PDF centres the window, so the far side decides.
    const off = checkSheetFit(doc, sheet(), undefined, win(330, -40, 380, 250));
    expect(off).toBeNull();
    const shifted = checkSheetFit(doc, sheet(), undefined, win(330, -100, 380, 250));
    expect(shifted?.needMm.height).toBeCloseTo(2 * (240 - 75), 6);
  });

  it('measures an empty window as it is', () => {
    const issue = checkSheetFit(doc, sheet(), undefined, win(1000, 0, 1300, 50));
    expect(issue?.needMm.width).toBeCloseTo(300, 6);
    expect(issue?.empty).toBe(true);
  });
});

describe('pdf-vindue-ark: the viewport a sheet gets from a window', () => {
  const box = { minX: 320, minY: -10, maxX: 390, maxY: 250 };

  it('shows exactly the window at the chosen scale, centred where the PDF puts it', () => {
    const doc = drawing('mm', [[340, 0, 370, 240]]);
    const vp = windowSheetViewport(doc, sheet({ scale: 2 }), box);
    expect(vp.scale).toBe(2);
    expect(vp.camera).toMatchObject({ x: 355, y: 120 });
    expect(vp.width).toBeCloseTo(35, 6);
    expect(vp.height).toBeCloseTo(130, 6);
    expect(vp.x + vp.width / 2).toBeCloseTo(105, 1);
    expect(vp.viewTwistAngle).toBeUndefined();
  });

  it('uses inches in an inch drawing', () => {
    const doc = drawing('in', [[0, 0, 6, 2]]);
    const vp = windowSheetViewport(doc, sheet({ paperSize: 'Letter', orientation: 'landscape', scale: 1 }), { minX: -0.5, minY: -0.5, maxX: 6.5, maxY: 2.5 });
    expect(vp.width).toBeCloseTo(7 * 25.4, 6);
    expect(vp.height).toBeCloseTo(3 * 25.4, 6);
  });

  it('with Fit takes the largest standard scale that shows the whole window', () => {
    const doc = drawing('mm', [[0, 0, 380, 80]]);
    const vp = windowSheetViewport(doc, sheet({ scale: 0, showTitleBlock: true }), { minX: -10, minY: -10, maxX: 390, maxY: 90 });
    expect(vp.scale).toBe(2.5);
    expect(vp.width).toBeCloseTo(160, 6);
  });

  it('cuts a window larger than the sheet at its edge, like the PDF', () => {
    const doc = drawing('mm', [[0, 0, 380, 80]]);
    const free = sheetFreeAreaMm(sheet());
    const vp = windowSheetViewport(doc, sheet(), { minX: -10, minY: -10, maxX: 390, maxY: 90 });
    expect(vp.scale).toBe(1);
    expect(vp.width).toBeCloseTo(free.width, 6);
    expect(vp.height).toBeCloseTo(100, 6);
  });
});
