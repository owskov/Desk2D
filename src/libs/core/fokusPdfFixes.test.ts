import { describe, expect, it } from 'vitest';
import {
  applyPreflightFix,
  createBlankDocument,
  getPreExportCheck,
  makeBaseProps,
  resolveDimStyle,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
} from './index';
import {
  applyLegibleDimScale,
  checkDimLegibility,
  MIN_PRINTED_DIM_ARROW_MM,
  MIN_PRINTED_DIM_TEXT_MM,
  plotScalesForLayout,
  printedMm,
} from './dimLegibility';
import { parseDxf } from '@dxf/index';
import {
  defaultBatchExportFileName,
  fitSheetViewportsToPaper,
  formatSheetLabelWithPaper,
  inspectLayoutViewports,
  PLOT_SCALE_PRESETS,
  resolveDialogDownloadWorkflow,
  resolveModelPlotLayout,
} from './viewportSheetCheck';

function makeDocWithDims(textHeight: number, arrowSize: number, scale = 1): CadDocument {
  const doc = createBlankDocument('Apartment', 'mm');
  const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
    ({ ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
  const dim = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
    ({
      ...makeBaseProps(doc),
      id,
      type: 'dimension',
      dimType: 'linear',
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
      textPos: { x: (x1 + x2) / 2, y: y1 - 500 },
    }) as CadEntity;
  const dimStyle = { ...doc.dimStyle, textHeight, arrowSize, scale };
  return {
    ...doc,
    dimStyle,
    dimStyles: (doc.dimStyles ?? []).map((s) => (s.name === dimStyle.name ? { ...s, textHeight, arrowSize, scale } : s)),
    entities: [
      line('L1', 0, 0, 12000, 0),
      line('L2', 12000, 0, 12000, 8000),
      line('L3', 12000, 8000, 0, 8000),
      line('L4', 0, 8000, 0, 0),
      dim('D1', 0, 0, 12000, 0),
    ],
  };
}

describe('fokus-pdf-01 · 1) Tiny, empty or off-paper DXF viewports', () => {
  it('detects the microscopic imported viewport on r12-ac1009-sample.dxf and fixes it without mutating input', async () => {
    const fsName = 'node:fs';
    const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string, enc: 'utf8') => string };
    const doc = parseDxf(readFileSync('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf', 'utf8'), 'r12-ac1009-sample.dxf');
    const layout = doc.layouts[0];
    expect(layout.viewports?.length).toBeGreaterThan(0);

    const check = inspectLayoutViewports(doc, layout);
    expect(check.hasIssue).toBe(true);
    expect(check.allBad).toBe(true);
    expect(check.reasons).toContain('tiny');

    // Opening PDF from Model Space shows the drawing directly without changing the sheet.
    const modelPreviewLayout = resolveModelPlotLayout(doc, layout, true);
    expect(modelPreviewLayout.viewports).toBeUndefined();
    expect(doc.layouts[0].viewports).toEqual(layout.viewports);

    // Dimension legibility never computes a suggestion from a tiny/unusable viewport.
    expect(checkDimLegibility(doc, layout)).toBeNull();

    // Pre-Export Check also reports the viewport issue and offers a 1-click fix.
    const precheck = getPreExportCheck(doc, 'en');
    const vpCat = precheck.find((c) => c.key === 'sheetViewports');
    expect(vpCat).toBeDefined();
    expect(vpCat!.count).toBeGreaterThan(0);
    expect(vpCat!.fix).toBe('fitSheetViewports');

    // One-click fix fits the view to the sheet cleanly in a single immutable update.
    const fixedLayout = fitSheetViewportsToPaper(doc, layout);
    expect(fixedLayout).not.toBe(layout);
    expect(inspectLayoutViewports(doc, fixedLayout).hasIssue).toBe(false);
    expect(layout.viewports?.[0].width).toBeLessThan(15); // original untouched

    // Pre-Export Check fix clears the issue too.
    const preFixed = applyPreflightFix(doc, 'fitSheetViewports');
    expect(preFixed.changed).toBeGreaterThan(0);
    expect(getPreExportCheck(preFixed.doc, 'en').find((c) => c.key === 'sheetViewports')?.count).toBe(0);
  });

  it('detects off-paper and empty viewports (all layers VP-frozen or fixed camera off-target)', () => {
    const doc = makeDocWithDims(140, 100);
    const offPaper: LayoutConfig = {
      ...doc.layouts[0],
      viewports: [{ id: 'vp-off', x: 600, y: 500, width: 100, height: 80, scale: 0, locked: false, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [] }],
    };
    const offCheck = inspectLayoutViewports(doc, offPaper);
    expect(offCheck.hasIssue).toBe(true);
    expect(offCheck.reasons).toContain('outside');
    expect(checkDimLegibility(doc, offPaper)).toBeNull();
    expect(inspectLayoutViewports(doc, fitSheetViewportsToPaper(doc, offPaper)).hasIssue).toBe(false);

    const allFrozen: LayoutConfig = {
      ...doc.layouts[0],
      viewports: [{ id: 'vp-frz', x: 20, y: 40, width: 360, height: 220, scale: 0, locked: false, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: ['0'] }],
    };
    const frzCheck = inspectLayoutViewports(doc, allFrozen);
    expect(frzCheck.hasIssue).toBe(true);
    expect(frzCheck.reasons).toContain('empty');
    expect(inspectLayoutViewports(doc, fitSheetViewportsToPaper(doc, allFrozen)).hasIssue).toBe(false);

    const offTarget: LayoutConfig = {
      ...doc.layouts[0],
      viewports: [{ id: 'vp-miss', x: 20, y: 40, width: 360, height: 220, scale: 10, locked: false, camera: { x: 999999, y: 999999, zoom: 1 }, frozenLayers: [] }],
    };
    const missCheck = inspectLayoutViewports(doc, offTarget);
    expect(missCheck.hasIssue).toBe(true);
    expect(missCheck.reasons).toContain('empty');
    expect(inspectLayoutViewports(doc, fitSheetViewportsToPaper(doc, offTarget)).hasIssue).toBe(false);
  });

  it('leaves a normal sheet viewport untouched', () => {
    const doc = makeDocWithDims(140, 100);
    const okLayout: LayoutConfig = {
      ...doc.layouts[0],
      viewports: [{ id: 'vp-ok', x: 20, y: 40, width: 360, height: 220, scale: 50, locked: false, camera: { x: 6000, y: 4000, zoom: 1 }, frozenLayers: [] }],
    };
    const check = inspectLayoutViewports(doc, okLayout);
    expect(check.hasIssue).toBe(false);
    expect(check.allBad).toBe(false);
    expect(resolveModelPlotLayout(doc, okLayout, true)).toBe(okLayout);
  });
});

describe('fokus-pdf-01 · 2) Dimension legibility: fix arrows only when text is already legible', () => {
  it('enlarges only arrowSize (never overall scale or textHeight) when text is >= 1.8 mm and arrows are tiny', () => {
    // Matches r2000-ac1015-apartment.dxf at 1:50: text 140/50 = 2.8 mm (legible), arrow 6/50 = 0.12 mm (too small).
    const doc = makeDocWithDims(140, 6, 1);
    const a3: LayoutConfig = { ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 50 };

    const check = checkDimLegibility(doc, a3);
    expect(check).not.toBeNull();
    expect(check!.fixKind).toBe('arrows');
    expect(check!.fixFactor).toBeNull();
    expect(check!.textMm).toBeCloseTo(2.8, 5);
    expect(check!.arrowMm).toBeCloseTo(0.12, 5);

    const fixed = applyLegibleDimScale(doc, 50);
    expect(fixed).not.toBe(doc);
    // Overall scale and text height MUST stay unchanged (text stays 2.8 mm, never blown up to 42 mm!).
    expect(fixed.dimStyle.scale).toBe(1);
    expect(fixed.dimStyle.textHeight).toBe(140);
    const d = fixed.entities.find((e) => e.id === 'D1')!;
    const st = resolveDimStyle(d as Extract<CadEntity, { type: 'dimension' }>, fixed);
    expect(printedMm(st.textHeight * st.scale, 1, 50)).toBeCloseTo(2.8, 5);
    expect(printedMm(st.arrowSize * st.scale, 1, 50)).toBeGreaterThanOrEqual(MIN_PRINTED_DIM_ARROW_MM - 1e-6);
    expect(checkDimLegibility(fixed, a3)).toBeNull();
  });

  it('does not let extreme tiny arrows explode text when both text and arrows are too small', () => {
    const doc = makeDocWithDims(10, 0.5, 1);
    const a3: LayoutConfig = { ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 50 };
    const fixed = applyLegibleDimScale(doc, 50);
    const d = fixed.entities.find((e) => e.id === 'D1')!;
    const st = resolveDimStyle(d as Extract<CadEntity, { type: 'dimension' }>, fixed);
    const printedText = printedMm(st.textHeight * st.scale, 1, 50);
    const printedArrow = printedMm(st.arrowSize * st.scale, 1, 50);
    expect(printedText).toBeGreaterThanOrEqual(MIN_PRINTED_DIM_TEXT_MM);
    expect(printedText).toBeLessThanOrEqual(5); // never blown up to 36 mm!
    expect(printedArrow).toBeGreaterThanOrEqual(MIN_PRINTED_DIM_ARROW_MM - 1e-6);
    expect(checkDimLegibility(fixed, a3)).toBeNull();
  });
});

describe('fokus-pdf-01 · 3) Plot scale quick presets', () => {
  it('provides Fit, 1:1, 1:10, 1:20, 1:50, 1:100 in order', () => {
    expect(PLOT_SCALE_PRESETS).toEqual([0, 1, 2, 5, 10, 20, 50, 100]);
  });
});

describe('fokus-pdf-01 · 4) Multi-sheet labels and single-drawing batch filename', () => {
  it('never repeats paper size when sheet name already contains it', () => {
    expect(formatSheetLabelWithPaper('Layout 1 (A3)', 'A3')).toBe('Layout 1 (A3)');
    expect(formatSheetLabelWithPaper('Layout 2 (A4)', 'A4')).toBe('Layout 2 (A4)');
    expect(formatSheetLabelWithPaper('Plan', 'A3')).toBe('Plan (A3)');
    expect(formatSheetLabelWithPaper('Whole model', 'A3')).toBe('Whole model (A3)');
    expect(formatSheetLabelWithPaper('Layout 1 (A4)', 'A3')).toBe('Layout 1 (A4) (A3)');
  });

  it('uses the drawing name when only one drawing is selected in Export All as PDF', () => {
    expect(defaultBatchExportFileName('pdf-merged', ['Studio_FloorPlan.f2d'])).toBe('Studio_FloorPlan');
    expect(defaultBatchExportFileName('pdf-merged', ['My Plan.dxf'])).toBe('My Plan');
    expect(defaultBatchExportFileName('pdf-merged', ['A.f2d', 'B.f2d'])).toBe('Desk2D_All_Drawings');
    expect(defaultBatchExportFileName('pdf-zip', ['Studio_FloorPlan.f2d'])).toBe('Studio_FloorPlan');
    expect(defaultBatchExportFileName('pdf-zip', ['A.f2d', 'B.f2d'])).toBe('Desk2D_All_PDFs');
  });
});

describe('fokus-pdf-02 · 1) Dim legibility ignores viewport-frozen and non-plotting layers (fund 3)', () => {
  it('ignores huge geometry on viewport-frozen layers in a 45° rotated FIT viewport', () => {
    const base = createBlankDocument('RotatedFrozenFit', 'mm');
    const doc: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        { name: 'BIG_FROZEN', color: '#888888', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      entities: [
        // 100×60 mm visible part on layer 0 with legible ISO-25 dimension (text 10 mm, arrow 6 mm)
        { ...makeBaseProps(base), id: 'p1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
        { ...makeBaseProps(base), id: 'p2', type: 'line', layer: '0', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } } as CadEntity,
        { ...makeBaseProps(base), id: 'd1', type: 'dimension', dimType: 'linear', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -20 } } as CadEntity,
        // Huge 4000×4000 mm geometry on BIG_FROZEN (frozen inside the viewport!)
        { ...makeBaseProps(base), id: 'big1', type: 'line', layer: 'BIG_FROZEN', p1: { x: 0, y: 0 }, p2: { x: 4000, y: 4000 } } as CadEntity,
      ],
    };
    const layout: LayoutConfig = {
      ...doc.layouts[0],
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 0,
      viewports: [
        {
          id: 'vp1',
          x: 20,
          y: 35,
          width: 240,
          height: 150,
          camera: { x: 50, y: 30, zoom: 1 },
          scale: 0,
          viewTwistAngle: Math.PI / 4,
          frozenLayers: ['BIG_FROZEN'],
          locked: false,
        },
      ],
    };
    const scales = plotScalesForLayout(doc, layout);
    expect(scales).toHaveLength(1);
    expect(scales[0].scale).toBeLessThan(2); // ~1:1, NOT ~1:35!
    expect(checkDimLegibility(doc, layout)).toBeNull();
  });

  it('ignores huge geometry on non-plotting (Plot-off) layers when estimating FIT scale', () => {
    const base = createBlankDocument('NonPlotFit', 'mm');
    const doc: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        { name: 'NOPLOT_BIG', color: '#888888', visible: true, frozen: false, locked: false, printable: false, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      entities: [
        { ...makeBaseProps(base), id: 'p1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 120, y: 80 } } as CadEntity,
        { ...makeBaseProps(base), id: 'd1', type: 'dimension', dimType: 'linear', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 }, textPos: { x: 60, y: -15 } } as CadEntity,
        { ...makeBaseProps(base), id: 'np1', type: 'line', layer: 'NOPLOT_BIG', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 5000 } } as CadEntity,
      ],
    };
    const a4Fit: LayoutConfig = { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0, viewports: [] };
    const scales = plotScalesForLayout(doc, a4Fit);
    expect(scales).toHaveLength(1);
    expect(scales[0].scale).toBeLessThan(2);
    expect(checkDimLegibility(doc, a4Fit)).toBeNull();
  });

  it('ignores dimensions whose own layer is frozen in the sheet viewport', () => {
    const base = createBlankDocument('FrozenDimLayer', 'mm');
    const doc: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        { name: 'DIM_FROZEN', color: '#00aaff', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      entities: [
        { ...makeBaseProps(base), id: 'p1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 0 } } as CadEntity,
        // Small dimension at 1:50 (0.2 mm text), but frozen in vp1!
        { ...makeBaseProps(base), id: 'dFrozen', type: 'dimension', dimType: 'linear', layer: 'DIM_FROZEN', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 0 }, textPos: { x: 2500, y: -200 } } as CadEntity,
      ],
    };
    const layout: LayoutConfig = {
      ...doc.layouts[0],
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 0,
      viewports: [
        {
          id: 'vp1',
          x: 20,
          y: 35,
          width: 360,
          height: 220,
          camera: { x: 2500, y: 0, zoom: 1 },
          scale: 50,
          frozenLayers: ['DIM_FROZEN'],
          locked: false,
        },
      ],
    };
    expect(checkDimLegibility(doc, layout)).toBeNull();
  });
});

describe('fokus-pdf-02 · 2) Publish PDF opened from Plot counts as completed plot workflow', () => {
  it('maps layouts Publish PDF download to plot only when Publish was launched from the Plot dialog', () => {
    expect(resolveDialogDownloadWorkflow('layouts', 'Plan.pdf', true)).toBe('plot');
    expect(resolveDialogDownloadWorkflow('layouts', 'PLAN.PDF', true)).toBe('plot');
    expect(resolveDialogDownloadWorkflow('layouts', 'Plan.pdf', false)).toBe('layouts');
    expect(resolveDialogDownloadWorkflow('layouts', 'Package.zip', true)).toBe('layouts');
    expect(resolveDialogDownloadWorkflow('plot', 'Plan.pdf', false)).toBe('plot');
    expect(resolveDialogDownloadWorkflow('batchExport', 'All.pdf', true)).toBe('batchExport');
  });
});

describe('fokus-pdf-03 · XREF frozen/non-plotting layers in dimLegibility & comma dimensions in PDF', () => {
  it('ignores XREF layers frozen in the layer list, frozen in the viewport, or Plot-off when estimating FIT dim scale', () => {
    const base = createBlankDocument('XrefFrozenFit', 'mm');
    const xrefBase: CadEntity = {
      ...makeBaseProps(base),
      id: 'x1',
      type: 'xref',
      layer: '0',
      name: 'Ref',
      fileName: 'Ref.dxf',
      position: { x: 0, y: 0 },
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: 1,
      loaded: true,
      layers: [
        { name: 'SMALL', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
        { name: 'BIG_FROZEN', color: '#888888', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
        { name: 'BIG_NOPLOT', color: '#888888', visible: true, frozen: false, locked: false, printable: false, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      layerOverrides: {
        BIG_FROZEN: { frozen: true },
      },
      entities: [
        { ...makeBaseProps(base), id: 'xs', type: 'line', layer: 'SMALL', p1: { x: 0, y: 0 }, p2: { x: 100, y: 60 } } as CadEntity,
        { ...makeBaseProps(base), id: 'xb1', type: 'line', layer: 'BIG_FROZEN', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 5000 } } as CadEntity,
        { ...makeBaseProps(base), id: 'xb2', type: 'line', layer: 'BIG_NOPLOT', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 5000 } } as CadEntity,
      ],
    } as CadEntity;
    const doc: CadDocument = {
      ...base,
      entities: [
        xrefBase,
        { ...makeBaseProps(base), id: 'd1', type: 'dimension', dimType: 'linear', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } } as CadEntity,
      ],
    };
    const a4Fit: LayoutConfig = { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0, viewports: [] };
    expect(plotScalesForLayout(doc, a4Fit)[0].scale).toBeLessThan(2);
    expect(checkDimLegibility(doc, a4Fit)).toBeNull();

    // Also test layer-list-frozen XREF layer WITHOUT any Plot-off layer in the document
    const xrefFrozenOnly = {
      ...(xrefBase as Extract<CadEntity, { type: 'xref' }>),
      layers: [
        { name: 'SMALL', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
        { name: 'BIG_FROZEN', color: '#888888', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      layerOverrides: { BIG_FROZEN: { frozen: true } },
      entities: [
        { ...makeBaseProps(base), id: 'xs', type: 'line', layer: 'SMALL', p1: { x: 0, y: 0 }, p2: { x: 100, y: 60 } } as CadEntity,
        { ...makeBaseProps(base), id: 'xb1', type: 'line', layer: 'BIG_FROZEN', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 5000 } } as CadEntity,
      ],
    } as CadEntity;
    const docFrozenOnly: CadDocument = { ...doc, entities: [xrefFrozenOnly, doc.entities[1]] };
    expect(plotScalesForLayout(docFrozenOnly, a4Fit)[0].scale).toBeLessThan(2);
    expect(checkDimLegibility(docFrozenOnly, a4Fit)).toBeNull();

    // Also test viewport-frozen XREF layer (Ref|BIG_VP) when not frozen globally in layerOverrides
    const xrefVp = {
      ...(xrefBase as Extract<CadEntity, { type: 'xref' }>),
      layerOverrides: {},
      layers: [
        { name: 'SMALL', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
        { name: 'BIG_VP', color: '#888888', visible: true, frozen: false, locked: false, printable: true, lineweight: 0.25, linetype: 'CONTINUOUS' },
      ],
      entities: [
        { ...makeBaseProps(base), id: 'xs', type: 'line', layer: 'SMALL', p1: { x: 0, y: 0 }, p2: { x: 100, y: 60 } } as CadEntity,
        { ...makeBaseProps(base), id: 'xbv', type: 'line', layer: 'BIG_VP', p1: { x: 0, y: 0 }, p2: { x: 5000, y: 5000 } } as CadEntity,
      ],
    } as CadEntity;
    const docVp: CadDocument = { ...doc, entities: [xrefVp, doc.entities[1]] };
    const vpLayout: LayoutConfig = {
      ...a4Fit,
      viewports: [
        {
          id: 'vp1',
          x: 20,
          y: 35,
          width: 240,
          height: 150,
          camera: { x: 50, y: 30, zoom: 1 },
          scale: 0,
          frozenLayers: ['Ref|BIG_VP'],
          locked: false,
        },
      ],
    };
    expect(plotScalesForLayout(docVp, vpLayout)[0].scale).toBeLessThan(2);
    expect(checkDimLegibility(docVp, vpLayout)).toBeNull();
  });

  it('preserves comma decimal separator in PDF output alongside legible dim scale fix', async () => {
    const { exportDocumentToPdf } = await import('@export/pdfExporter');
    const base = createBlankDocument('CommaDimPdf', 'mm');
    const doc: CadDocument = {
      ...base,
      dimStyle: { ...base.dimStyle, decimalSeparator: ',', precision: 2, scale: 1 },
      dimStyles: (base.dimStyles ?? []).map((s) =>
        s.name === base.dimStyle.name ? { ...s, decimalSeparator: ',', precision: 2, scale: 1 } : s,
      ),
      entities: [
        { ...makeBaseProps(base), id: 'l1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 12.5, y: 0 } } as CadEntity,
        { ...makeBaseProps(base), id: 'd1', type: 'dimension', dimType: 'linear', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 12.5, y: 0 }, textPos: { x: 6.25, y: -15 } } as CadEntity,
      ],
    };
    const a4: LayoutConfig = { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 1, viewports: [] };
    const bytes = exportDocumentToPdf(doc, a4);
    const pdfText = new TextDecoder('latin1').decode(bytes);
    expect(pdfText).toContain('12,50');
    expect(pdfText).not.toContain('(12.50)');
  });
});
