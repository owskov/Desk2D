import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  resolveInsertEntities,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type InsertEntity,
  type LayoutConfig,
  type PlotAreaChoice,
} from '@core/index';
import { splitBlockSource } from '@core/blockFieldEntry';
import { dimensionDisplayGeometry } from '@core/dimensionDisplay';
import { checkDimLegibility } from '@core/dimLegibility';
import { nestSheetsOnlyDoc } from '@cam/index';
import {
  assessTiledSheetGrid,
  buildModelPlotBaseLayout,
  formatPlotScaleLabel,
  resolveInitialPlotSource,
  resolveModelSelectionArea,
  TILED_SHEET_MAX_LIMIT,
  TILED_SHEET_WARN_LIMIT,
} from '@core/plotTarget';
import type { Point2D } from '@geom/index';
import { computeTiledPdfGrid, exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { checkSheetFit } from './sheetFit';

const PT = 72 / 25.4;

function pdfMediaBoxMm(bytes: Uint8Array): [number, number] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const m = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(raw);
  if (!m) throw new Error('PDF has no MediaBox');
  return [Number(m[1]) / PT, Number(m[2]) / PT];
}

function pdfStrokesMm(bytes: Uint8Array): Array<{ color: string; pts: Point2D[] }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const stream = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map((s) => s[1])
    .find((s) => / [ml]\b/.test(s)) ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  const out: Array<{ color: string; pts: Point2D[] }> = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  const P = (x: number, y: number): Point2D => ({
    x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT,
    y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT,
  });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) {
      num.push(Number(t));
      continue;
    }
    switch (t) {
      case 'q':
        st.push({ ctm: [...ctm], s: stroke });
        break;
      case 'Q': {
        const s = st.pop();
        if (s) {
          ctm = s.ctm;
          stroke = s.s;
        }
        break;
      }
      case 'cm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        ctm = [
          a * ctm[0] + b * ctm[2],
          a * ctm[1] + b * ctm[3],
          c * ctm[0] + d * ctm[2],
          c * ctm[1] + d * ctm[3],
          e * ctm[0] + f * ctm[2] + ctm[4],
          e * ctm[1] + f * ctm[3] + ctm[5],
        ];
        break;
      }
      case 'RG':
        stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(',');
        break;
      case 'm':
        path.push([P(num[num.length - 2], num[num.length - 1])]);
        break;
      case 'l':
      case 'c':
        path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1]));
        break;
      case 're': {
        const [x, y, w, h] = num.slice(-4);
        path.push([P(x, y), P(x + w, y + h)]);
        break;
      }
      case 'S':
      case 's':
      case 'B':
        out.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: hexOf(stroke), pts })));
        path = [];
        break;
      case 'n':
      case 'f':
      case 'f*':
        path = [];
        break;
    }
    num = [];
  }
  return out;
}

/**
 * Synthetic floor plan (12 000 × 8 000 mm) with:
 * - Outer hall in red (#cc0000): (0,0)-(12000,8000)
 * - Window room in green (#008800): (0,0)-(6000,4000)
 * - Bathroom in blue (#0000cc): (1000,1000)-(4000,3000) (3000 × 2000 mm)
 * Optional A3 Layout 1 with a healthy 1:50 viewport covering the whole hall.
 */
function makePlanDoc(withViewportSheet: boolean): {
  doc: CadDocument;
  bathIds: string[];
  windowBox: { minX: number; minY: number; maxX: number; maxY: number };
} {
  const doc = createBlankDocument('WorkshopHall', 'mm');
  const b = makeBaseProps(doc);
  const rect = (prefix: string, color: string, x0: number, y0: number, x1: number, y1: number): CadEntity[] => [
    { ...b, id: `${prefix}1`, color, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
    { ...b, id: `${prefix}2`, color, type: 'line', p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
    { ...b, id: `${prefix}3`, color, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
    { ...b, id: `${prefix}4`, color, type: 'line', p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
  ];
  const hall = rect('h', '#cc0000', 0, 0, 12000, 8000);
  const wing = rect('w', '#008800', 0, 0, 6000, 4000);
  const bath = rect('b', '#0000cc', 1000, 1000, 4000, 3000);
  doc.entities = [...hall, ...wing, ...bath];
  doc.activeSpace = 'model';
  if (withViewportSheet) {
    doc.layouts = [
      {
        id: 'layout-1',
        name: 'Layout 1 (A3)',
        paperSize: 'A3',
        orientation: 'landscape',
        scale: 0,
        monochrome: false,
        showTitleBlock: true,
        title: 'Workshop Hall',
        author: '',
        drawingNumber: '',
        revision: '',
        viewports: [
          {
            id: 'vp-50',
            x: 20,
            y: 45,
            width: 380,
            height: 230,
            scale: 50,
            camera: { x: 6000, y: 4000, zoom: 1 },
            frozenLayers: [],
            locked: false,
          },
        ],
      },
    ];
  } else {
    doc.layouts = [];
  }
  return {
    doc,
    bathIds: bath.map((e) => e.id),
    windowBox: { minX: -50, minY: -50, maxX: 6050, maxY: 4050 },
  };
}

describe('pdf-omraade-ark-01: Model plot target, measured PDF facit, scale labels, tiled guard & CTB/MCP parity', () => {
  it('opens on Model when standing in Model even if Layout 1 has a 1:50 viewport, and on the sheet when standing on a sheet', () => {
    const { doc } = makePlanDoc(true);
    expect(resolveInitialPlotSource(doc)).toBe('model');

    const modelBase = buildModelPlotBaseLayout(doc);
    expect(modelBase.id).toBe('__model__');
    expect(modelBase.viewports).toBeUndefined();
    expect(modelBase.paperEntities).toBeUndefined();
    // Layout 1 stays untouched with its 1:50 viewport
    expect(doc.layouts[0].viewports).toHaveLength(1);
    expect(doc.layouts[0].viewports![0].scale).toBe(50);

    const onSheetDoc: CadDocument = { ...doc, activeSpace: 'layout-1' };
    expect(resolveInitialPlotSource(onSheetDoc)).toBe('layout-1');
    expect(resolveInitialPlotSource(onSheetDoc, 'model')).toBe('model');
    expect(resolveInitialPlotSource(doc, 'layout-1')).toBe('layout-1');
  });

  it('never silently recalls a stale selection when nothing is selected on canvas', () => {
    const { doc, bathIds } = makePlanDoc(true);
    const stale: PlotAreaChoice = { kind: 'selection', ids: bathIds };
    expect(resolveModelSelectionArea(doc, [], stale)).toEqual({ kind: 'extents' });
    // When objects ARE currently selected and selection was recalled, it uses the current selection.
    expect(resolveModelSelectionArea(doc, bathIds.slice(0, 2), stale)).toEqual({
      kind: 'selection',
      ids: bathIds.slice(0, 2),
    });
    // Without prior recall, selection is NOT auto-selected behind the user's back; user clicks Selection explicitly.
    expect(resolveModelSelectionArea(doc, bathIds, undefined)).toEqual({ kind: 'extents' });
  });

  it.each([
    { withSheet: false, paper: 'A3' as const, expectMedia: [420, 297] },
    { withSheet: true, paper: 'A3' as const, expectMedia: [420, 297] },
    { withSheet: false, paper: 'A4' as const, expectMedia: [297, 210] },
    { withSheet: true, paper: 'A4' as const, expectMedia: [297, 210] },
  ])(
    'Facit: Window at 1:50 and Selection at 1:20 measure true on $paper (viewport sheet present: $withSheet)',
    ({ withSheet, paper, expectMedia }) => {
      const { doc, bathIds, windowBox } = makePlanDoc(withSheet);
      const modelBase = buildModelPlotBaseLayout(doc);

      // 1) Window (6000 × 4000 mm) at 1:50 -> 120.0 × 80.0 mm on paper
      const winLayout: LayoutConfig = {
        ...modelBase,
        paperSize: paper,
        orientation: 'landscape',
        scale: 50,
        showTitleBlock: false,
      };
      const winPdf = exportDocumentToPdf(doc, winLayout, { plotArea: { kind: 'window', box: windowBox } });
      const [ww, wh] = pdfMediaBoxMm(winPdf);
      expect(ww).toBeCloseTo(expectMedia[0], 1);
      expect(wh).toBeCloseTo(expectMedia[1], 1);
      const winStrokes = pdfStrokesMm(winPdf);
      const greenWin = winStrokes.filter((s) => s.color === '#008800');
      expect(greenWin.length).toBeGreaterThanOrEqual(4);
      const gxs = greenWin.flatMap((s) => s.pts.map((p) => p.x));
      const gys = greenWin.flatMap((s) => s.pts.map((p) => p.y));
      expect(Math.max(...gxs) - Math.min(...gxs)).toBeCloseTo(120.0, 1);
      expect(Math.max(...gys) - Math.min(...gys)).toBeCloseTo(80.0, 1);

      // 2) Selection (Bathroom 3000 × 2000 mm) at 1:20 -> 150.0 × 100.0 mm on paper, ZERO red hall walls!
      const selLayout: LayoutConfig = {
        ...modelBase,
        paperSize: paper,
        orientation: 'landscape',
        scale: 20,
        showTitleBlock: false,
      };
      const selPdf = exportDocumentToPdf(doc, selLayout, { plotArea: { kind: 'selection', ids: bathIds } });
      const [sw, sh] = pdfMediaBoxMm(selPdf);
      expect(sw).toBeCloseTo(expectMedia[0], 1);
      expect(sh).toBeCloseTo(expectMedia[1], 1);
      const selStrokes = pdfStrokesMm(selPdf);
      expect(selStrokes.filter((s) => s.color === '#cc0000')).toHaveLength(0);
      expect(selStrokes.filter((s) => s.color === '#008800')).toHaveLength(0);
      const blueBath = selStrokes.filter((s) => s.color === '#0000cc');
      expect(blueBath).toHaveLength(4);
      const bxs = blueBath.flatMap((s) => s.pts.map((p) => p.x));
      const bys = blueBath.flatMap((s) => s.pts.map((p) => p.y));
      expect(Math.max(...bxs) - Math.min(...bxs)).toBeCloseTo(150.0, 1);
      expect(Math.max(...bys) - Math.min(...bys)).toBeCloseTo(100.0, 1);
    },
  );

  it('logs the viewport actual scale (1:50), never Fit/Tilpas/Tilpass, when a viewport sheet has layout.scale = 0', () => {
    const { doc } = makePlanDoc(true);
    const vpSheet = doc.layouts[0];
    expect(vpSheet.scale).toBe(0);
    expect(formatPlotScaleLabel(vpSheet, 'en')).toBe('1:50');
    expect(formatPlotScaleLabel(vpSheet, 'da')).toBe('1:50');
    expect(formatPlotScaleLabel(vpSheet, 'no')).toBe('1:50');

    const modelAt20: LayoutConfig = { ...buildModelPlotBaseLayout(doc), scale: 20 };
    expect(formatPlotScaleLabel(modelAt20, 'en')).toBe('1:20');

    const modelFit: LayoutConfig = { ...buildModelPlotBaseLayout(doc), scale: 0 };
    expect(formatPlotScaleLabel(modelFit, 'en')).toBe('Fit');
    expect(formatPlotScaleLabel(modelFit, 'no')).not.toBe('1:50');

    const tiled: LayoutConfig = { ...buildModelPlotBaseLayout(doc), tiledPrint: true, tileScale: 1, scale: 50 };
    expect(formatPlotScaleLabel(tiled, 'en')).toBe('1:1');
  });

  it('warns on excessive 1:1 tiled sheets (>16 warn, >200 hard limit) and suggests a standard single-sheet scale that fits', () => {
    const { doc } = makePlanDoc(true);
    const modelBase = buildModelPlotBaseLayout(doc);

    // Huge hall (12 000 × 8 000 mm) at 1:1 on A3 landscape -> ~900+ sheets (exceeds 200 hard limit!)
    const tiledCfg: LayoutConfig = {
      ...modelBase,
      paperSize: 'A3',
      orientation: 'landscape',
      tiledPrint: true,
      tileScale: 1,
      tileOverlapMm: 10,
      showTitleBlock: true,
    };
    const grid = computeTiledPdfGrid(doc, {
      paperSize: tiledCfg.paperSize,
      orientation: tiledCfg.orientation,
      scale: 1,
      overlapMm: 10,
    });
    expect(grid.totalSheets).toBeGreaterThan(TILED_SHEET_MAX_LIMIT);

    const warn = assessTiledSheetGrid(doc, tiledCfg, grid);
    expect(warn).not.toBeNull();
    expect(warn!.totalSheets).toBe(grid.totalSheets);
    expect(warn!.exceedsHardLimit).toBe(true);
    expect(warn!.warnLimit).toBe(TILED_SHEET_WARN_LIMIT);
    expect(warn!.hardLimit).toBe(TILED_SHEET_MAX_LIMIT);
    // The suggested scale MUST fit the whole drawing on 1 sheet without sheet-fit error!
    expect(warn!.singleSheetScale).toBe(50);
    expect(checkSheetFit(doc, { ...tiledCfg, tiledPrint: false, scale: warn!.singleSheetScale })).toBeNull();

    // Small 600 × 290 mm panel on A4 landscape -> 6 sheets -> NO warning
    const smallDoc = createBlankDocument('SmallPanel', 'mm');
    const b = makeBaseProps(smallDoc);
    smallDoc.entities = [
      { ...b, id: 's1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 600, y: 290 } },
    ] as CadEntity[];
    const smallCfg: LayoutConfig = {
      ...buildModelPlotBaseLayout(smallDoc),
      paperSize: 'A4',
      orientation: 'landscape',
      tiledPrint: true,
      tileScale: 1,
      tileOverlapMm: 10,
    };
    const smallGrid = computeTiledPdfGrid(smallDoc, { paperSize: 'A4', orientation: 'landscape', scale: 1, overlapMm: 10 });
    expect(smallGrid.totalSheets).toBe(6);
    expect(assessTiledSheetGrid(smallDoc, smallCfg, smallGrid)).toBeNull();
  });

  it('keeps script / macro / MCP exportDocumentToPdf byte-identical for a viewport sheet regardless of activeSpace', () => {
    const { doc } = makePlanDoc(true);
    const pdfFromModelSpace = exportDocumentToPdf({ ...doc, activeSpace: 'model' }, doc.layouts[0]);
    const pdfFromSheetSpace = exportDocumentToPdf({ ...doc, activeSpace: 'layout-1' }, doc.layouts[0]);
    expect(Array.from(pdfFromModelSpace)).toEqual(Array.from(pdfFromSheetSpace));
    // And the 12 000 mm hall wall inside the 1:50 viewport measures 240.0 mm on A3!
    const red = pdfStrokesMm(pdfFromModelSpace).filter((s) => s.color === '#cc0000');
    const xs = red.flatMap((s) => s.pts.map((p) => p.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(240.0, 1);
  });

  it('excludes nesting sheet frames with forPlot: true even when plotting Model or a Window from a drawing with a viewport sheet', () => {
    const { doc } = makePlanDoc(true);
    const b = makeBaseProps(doc);
    const boxLines = (prefix: string, color: string, x0: number, y0: number, x1: number, y1: number): CadEntity[] => [
      { ...b, id: `${prefix}1`, color, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { ...b, id: `${prefix}2`, color, type: 'line', p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { ...b, id: `${prefix}3`, color, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { ...b, id: `${prefix}4`, color, type: 'line', p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ];
    // Add a packed part (green, 500x300 at x=[2000..2500], y=[1000..1300]) and a nesting sheet frame (cyan)
    const nestedPart: CadEntity[] = boxLines('npart', '#16a34a', 2000, 1000, 2500, 1300).map((e) => ({
      ...e,
      nestCopy: { run: 'r1', role: 'part' as const, sheet: 1, place: 1, sourceIds: ['b1'] },
    }));
    const nestFrame: CadEntity[] = boxLines('nframe', '#06b6d4', 1800, 800, 3800, 2300).map((e) => ({
      ...e,
      nestCopy: { run: 'r1', role: 'sheet' as const, sheet: 1 },
    }));
    const nestedDoc: CadDocument = { ...doc, entities: [...doc.entities, ...nestedPart, ...nestFrame] };

    const plotDoc = nestSheetsOnlyDoc(nestedDoc, '_sheets', { forPlot: true });
    // Packed part keeps exact model coordinates so Window & Selection work identically
    expect(plotDoc.entities.some((e) => e.id === 'npart1')).toBe(true);
    expect(plotDoc.entities.some((e) => e.nestCopy?.role === 'sheet')).toBe(false);

    const modelAt10: LayoutConfig = {
      ...buildModelPlotBaseLayout(nestedDoc),
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 10,
      showTitleBlock: false,
      autoDarkenLightColors: false,
    };
    const pdf = exportDocumentToPdf(plotDoc, modelAt10, {
      plotArea: { kind: 'window', box: { minX: 1800, minY: 800, maxX: 3800, maxY: 2300 } },
    });
    const strokes = pdfStrokesMm(pdf);
    const partStrokes = strokes.filter((s) => s.color === '#16a34a');
    const frameStrokes = strokes.filter((s) => s.color === '#06b6d4');
    expect(partStrokes.length).toBeGreaterThanOrEqual(4);
    expect(frameStrokes.length).toBe(0);
    const xs = partStrokes.flatMap((s) => s.pts.map((p) => p.x));
    const ys = partStrokes.flatMap((s) => s.pts.map((p) => p.y));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(50.0, 1); // 500 mm @ 1:10
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(30.0, 1); // 300 mm @ 1:10
  });

  it('checks dimension legibility against the chosen Model area and scale, not the 1:50 sheet viewport', () => {
    const { doc, bathIds } = makePlanDoc(true);
    const b = makeBaseProps(doc);
    // Dimension sized cleanly for the 1:50 sheet (textHeight 2.5 * scale 50 = 125 mm -> 2.5 mm at 1:50)
    const docWithDim: CadDocument = {
      ...doc,
      dimStyle: { ...doc.dimStyle, textHeight: 2.5, arrowSize: 2.5, scale: 50 },
      entities: [
        ...doc.entities,
        {
          ...b,
          id: 'dim-bath',
          type: 'dimension',
          dimType: 'linear',
          p1: { x: 1000, y: 1000 },
          p2: { x: 4000, y: 1000 },
          textPos: { x: 2500, y: 800 },
        } as CadEntity,
      ],
    };

    // On the 1:50 viewport sheet, 125 / 50 = 2.5 mm -> clean!
    expect(checkDimLegibility(docWithDim, docWithDim.layouts[0])).toBeNull();

    // On Model at 1:10 with Selection including the dimension -> 125 / 10 = 12.5 mm > 8 mm -> tooLarge!
    const modelBase = buildModelPlotBaseLayout(docWithDim);
    const at10 = checkDimLegibility(
      docWithDim,
      { ...modelBase, scale: 10 },
      { kind: 'selection', ids: [...bathIds, 'dim-bath'] },
    );
    expect(at10?.status).toBe('tooLarge');
    expect(at10?.scale).toBe(10);
    expect(at10?.textMm).toBeCloseTo(12.5, 1);

    // On Model at 1:10 with Selection excluding the dimension -> null (only checks chosen area)!
    expect(
      checkDimLegibility(docWithDim, { ...modelBase, scale: 10 }, { kind: 'selection', ids: bathIds }),
    ).toBeNull();

    // On Model at Fit (scale 0) with a tight Window around the bathroom -> Fit is ~1:10 -> tooLarge!
    const fitWindow = checkDimLegibility(
      docWithDim,
      { ...modelBase, paperSize: 'A3', orientation: 'landscape', scale: 0 },
      { kind: 'window', box: { minX: 900, minY: 600, maxX: 4100, maxY: 3100 } },
    );
    expect(fitWindow?.status).toBe('tooLarge');
    expect(fitWindow?.estimated).toBe(true);
    expect(fitWindow!.scale).toBeLessThan(20);

    // On Model at 1:100 -> 125 / 100 = 1.25 mm < 1.8 mm -> tooSmall!
    const at100 = checkDimLegibility(docWithDim, { ...modelBase, scale: 100 });
    expect(at100?.status).toBe('tooSmall');
    expect(at100?.scale).toBe(100);

    // Tiled 1:1 on a viewport sheet with Selection excluding the dimension -> respects plotArea!
    expect(
      checkDimLegibility(
        docWithDim,
        { ...docWithDim.layouts[0], tiledPrint: true, tileScale: 1 },
        { kind: 'selection', ids: bathIds },
      ),
    ).toBeNull();
  });

  it('prints the exact same negative-DIMLFAC block dimension number in PDF as on the sheet (dimlfac-papirblok-01)', () => {
    const doc = createBlankDocument('Beslag', 'mm');
    const origin = { x: 0, y: 0 };
    const base = makeBaseProps(doc);
    const paperDim: DimensionEntity = {
      ...base,
      id: 'pdim',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 10, y: 30 },
      p2: { x: 50, y: 30 },
      textPos: { x: 30, y: 42 },
      styleOverrides: { linearFactor: -2, precision: 2 },
    };
    const modelDim: DimensionEntity = { ...paperDim, id: 'mdim' };
    const sheet = doc.layouts[0];
    sheet.name = 'Forside';
    sheet.paperEntities = [paperDim];
    doc.entities = [modelDim];
    const { geometry: paperGeo } = splitBlockSource([paperDim], origin, doc);
    const { geometry: modelGeo } = splitBlockSource([modelDim], origin, doc);
    doc.blocks.PaperDimBlk = { name: 'PaperDimBlk', basePoint: origin, entities: paperGeo.map((e) => ({ ...e, id: 'p_' + e.id })) };
    doc.blocks.ModelDimBlk = { name: 'ModelDimBlk', basePoint: origin, entities: modelGeo.map((e) => ({ ...e, id: 'm_' + e.id })) };

    const paperIns: InsertEntity = { ...base, id: 'ins-p', type: 'insert', blockName: 'PaperDimBlk', position: { x: 100, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0 };
    const modelIns: InsertEntity = { ...base, id: 'ins-m', type: 'insert', blockName: 'ModelDimBlk', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    doc.entities = [modelIns];
    sheet.paperEntities = [paperIns];
    sheet.viewports = [
      { id: 'vp-1', x: 10, y: 80, width: 120, height: 80, scale: 1, locked: false, frozenLayers: [], camera: { x: 30, y: 35, zoom: 1 } },
    ];

    // On the sheet, the block dimension displays 80.00 (40 * |-2|); in Model it displays 40.00.
    const sheetDoc: CadDocument = { ...doc, activeSpace: sheet.id };
    const sheetLabels = resolveInsertEntities(paperIns, sheetDoc)
      .filter((e): e is DimensionEntity => e.type === 'dimension')
      .map((d) => dimensionDisplayGeometry(d, sheetDoc).label);
    expect(sheetLabels).toEqual(['80.00']);

    // Both single-sheet PLOT PDF and multi-sheet PUBLISH PDF must print (80.00), matching the sheet!
    const plotPdfText = new TextDecoder('latin1').decode(exportDocumentToPdf(sheetDoc, sheet));
    expect(plotPdfText).toContain('(80.00)');
    expect(plotPdfText).toContain('(40.00)');

    const publishPdfText = new TextDecoder('latin1').decode(exportMultiLayoutPdf(sheetDoc));
    expect(publishPdfText).toContain('(80.00)');
    expect(publishPdfText).toContain('(40.00)');

    // Plotting Model space via buildModelPlotBaseLayout prints the model block's (40.00) and never the sheet's (80.00).
    const modelPdfText = new TextDecoder('latin1').decode(
      exportDocumentToPdf({ ...doc, activeSpace: 'model' }, { ...buildModelPlotBaseLayout(doc), scale: 1 }),
    );
    expect(modelPdfText).toContain('(40.00)');
    expect(modelPdfText).not.toContain('(80.00)');
  });
});
