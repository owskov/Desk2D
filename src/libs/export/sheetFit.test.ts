import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { exportDocumentToPdf } from './pdfExporter';
import { checkSheetFit, sheetFreeAreaMm } from './sheetFit';

// A flange of 300 × 160 mm plotted at 1:1: wider than an A4 sheet in either orientation.
function flange(width = 300, height = 160): CadDocument {
  const doc = createBlankDocument('mm');
  const outline: CadEntity = {
    id: 'outline',
    type: 'polyline',
    layer: '0',
    color: '#ffffff',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ],
  } as CadEntity;
  doc.entities = [outline];
  return doc;
}

function sheet(patch: Partial<LayoutConfig>): LayoutConfig {
  return { ...createBlankDocument('mm').layouts[1], viewports: [], ...patch } as LayoutConfig;
}

describe('checkSheetFit: a fixed scale that does not fit the sheet is caught before export', () => {
  it('uses the PDF model window: inside the 10 mm border and above the 22 mm title block', () => {
    const a4 = sheetFreeAreaMm({ paperSize: 'A4', orientation: 'landscape', showTitleBlock: true });
    expect(a4.width).toBeCloseTo(297 - 20 - 8 / (72 / 25.4), 3);
    expect(a4.height).toBeCloseTo(210 - 20 - 22 - 8 / (72 / 25.4), 3);
  });

  it('flags a 300 mm flange on A4 landscape at 1:1 and offers a larger sheet and a smaller scale', () => {
    const issue = checkSheetFit(flange(), sheet({ paperSize: 'A4', orientation: 'landscape', scale: 1 }));
    expect(issue).not.toBeNull();
    expect(issue!.needMm.width).toBeCloseTo(300, 6);
    expect(issue!.turn).toBeUndefined();
    expect(issue!.larger).toEqual({ paperSize: 'A3', orientation: 'landscape' });
    expect(issue!.scale).toBe(2);
  });

  it('offers portrait when a tall part only fits the turned sheet', () => {
    const issue = checkSheetFit(flange(150, 230), sheet({ paperSize: 'A4', orientation: 'landscape', scale: 1 }));
    expect(issue?.turn).toBe('portrait');
  });

  it('counts the title block: a part that fits without it is flagged with it', () => {
    const doc = flange(250, 170);
    expect(checkSheetFit(doc, sheet({ paperSize: 'A4', scale: 1, showTitleBlock: false }))).toBeNull();
    expect(checkSheetFit(doc, sheet({ paperSize: 'A4', scale: 1, showTitleBlock: true }))).not.toBeNull();
  });

  it('every offered fix really fits', () => {
    const doc = flange(1000, 500);
    const base = sheet({ paperSize: 'A3', orientation: 'landscape', scale: 1 });
    const issue = checkSheetFit(doc, base)!;
    expect(issue.larger).toEqual({ paperSize: 'A0', orientation: 'landscape' });
    expect(checkSheetFit(doc, { ...base, ...issue.larger! })).toBeNull();
    expect(checkSheetFit(doc, { ...base, scale: issue.scale })).toBeNull();
    expect(issue.scale).toBe(5);
  });

  it('stays quiet for fit-to-sheet, tiled print, viewport sheets and a drawing that fits', () => {
    const doc = flange();
    expect(checkSheetFit(doc, sheet({ paperSize: 'A4', scale: 0 }))).toBeNull();
    expect(checkSheetFit(doc, sheet({ paperSize: 'A4', scale: 1, tiledPrint: true }))).toBeNull();
    expect(checkSheetFit(doc, sheet({ paperSize: 'A2', scale: 1 }))).toBeNull();
    const vp = { id: 'vp', x: 20, y: 40, width: 100, height: 100, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, locked: false, frozenLayers: [] };
    expect(checkSheetFit(doc, sheet({ paperSize: 'A4', scale: 1, viewports: [vp as never] }))).toBeNull();
  });

  it('measures the same window the PDF clips the drawing to', () => {
    const corners = (doc: CadDocument, layout: LayoutConfig) => {
      doc.layouts = [layout];
      const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
      const clip = /([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(pdf)!;
      const [x, y, w, h] = clip.slice(1, 5).map(Number);
      return { x, y, w, h };
    };
    const doc = flange();
    const layout = sheet({ paperSize: 'A4', scale: 1 });
    const free = sheetFreeAreaMm(layout);
    const clip = corners(doc, layout);
    expect(clip.w / (72 / 25.4)).toBeCloseTo(free.width, 2);
    expect(clip.h / (72 / 25.4)).toBeCloseTo(free.height, 2);
  });
});
