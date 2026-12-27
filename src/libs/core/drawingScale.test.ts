import { beforeAll, describe, expect, it } from 'vitest';
import canvasSource from '../../components/CadCanvas.tsx?raw';
import dialogsSource from '../../components/Dialogs.tsx?raw';
import viewportSource from '../../components/SheetViewport.tsx?raw';
import sheetsSource from '../../components/SheetsDialog.tsx?raw';
import statusBarSource from '../../components/StatusBar.tsx?raw';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import appSource from '../../App.tsx?raw';
import sheetFitSource from '../export/sheetFit.ts?raw';
import { commandHistoryLine, commandPrompt } from './commandDisplay';
import { parsePlotScaleText } from './dimLegibility';
import { DRAWING_SCALES, formatDrawingScale, parseDrawingScale, QUICK_DRAWING_SCALES } from './drawingScale';
import { HELP_ARTICLES } from './helpContent';
import { sheetScaleLabel, VIEWPORT_SCALE_PRESETS } from './paperSheet';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type DimensionEntity, type LayoutConfig, type PaperViewport } from './index';
import { withFileTitleBlocks } from './titleBlockFile';
import { denominators } from './workingDrawing';
import { loadAppLanguage } from './i18n';
import { withTypedCommaMode } from './coords';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from '../export/drawingDwg';
import { buildBatchPdfExport, planBatchPdf, BATCH_PDF_DEFAULTS } from '../export/batchFileOps';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { renderPaperSpaceLayout } from '../renderer/canvasRenderer';
import { boxOf, pdfStrokes, pdfTexts, recordCanvas } from '../../test-support/sheetMeasure';

// maalestok-forstoerret-01 (facit first). A machine drawing with an enlarged detail gets a real scale:
// 2:1, 5:1, 10:1, 20:1 and 50:1 (ISO 5455) come from one shared list, typed scales mean the same everywhere,
// 5:1 is shown as 5:1 everywhere, and a 10 mm line prints 50 mm long at 5:1 while its dimension still says 10.
// The scale is stored as before (the denominator N of 1:N, so 5:1 is 0.2): old files with 0.2 are unchanged.

const MARK = '#ff00ff';
const ENLARGED: Array<[string, number]> = [['2:1', 0.5], ['5:1', 0.2], ['10:1', 0.1], ['20:1', 0.05], ['50:1', 0.02]];

describe('one shared scale list with the ISO 5455 enlargements', () => {
  it('has 2:1, 5:1, 10:1, 20:1 and 50:1 next to the reductions, largest first', () => {
    for (const [, d] of ENLARGED) expect(DRAWING_SCALES).toContain(d);
    for (const d of [1, 2, 5, 10, 20, 25, 50, 100, 200, 500]) expect(DRAWING_SCALES).toContain(d);
    for (const d of [1000, 2000, 5000, 10000]) expect(DRAWING_SCALES).toContain(d);
    expect([...DRAWING_SCALES]).toEqual([...DRAWING_SCALES].sort((a, b) => a - b));
    for (const d of QUICK_DRAWING_SCALES) expect(DRAWING_SCALES).toContain(d);
  });

  it('is the list of Page Setup, the viewport, the canvas picker and the working drawing (no copy per dialog)', () => {
    expect(VIEWPORT_SCALE_PRESETS).toEqual([0, ...DRAWING_SCALES]);
    expect(denominators).toEqual(DRAWING_SCALES);
    // The dialogs build their options from the shared list and label them with the shared formatter.
    for (const [name, src] of [['CadCanvas', canvasSource], ['SheetViewport', viewportSource], ['SheetsDialog', sheetsSource], ['Dialogs', dialogsSource]] as const) {
      expect(src, name).toMatch(/formatDrawingScale/);
      expect(src, `${name} writes no "1:" label of its own`).not.toMatch(/`1:\$\{|>1:\{/);
    }
    // The PDF dialog offers the list too, not only a text field.
    expect(dialogsSource).toMatch(/data-testid="plot-scale-preset"/);
    // The "smaller scale" suggestion of the PDF dialog picks from the same list.
    expect(sheetFitSource).toMatch(/STANDARD_SCALES = DRAWING_SCALES/);
  });
});

describe('a typed scale means the same everywhere', () => {
  it.each([
    ['5:1', 0.2], ['1:20', 20], ['1/20', 20], ['0,2', 0.2], ['0.2', 0.2], [' 5 : 1 ', 0.2], ['2:1', 0.5], ['50:1', 0.02],
    ['5', 5], ['50', 50], ['12,5', 12.5], ['1:1', 1], ['1:2.5', 2.5],
  ])('"%s" is 1:N with N = %s', (text, d) => {
    expect(parseDrawingScale(text)).toBeCloseTo(d, 12);
    // The PDF dialog uses the same reading.
    expect(parsePlotScaleText(text)).toBeCloseTo(d, 12);
  });

  it.each(['', 'abc', '5:0', '0:1', '2:50', '-5', '1:', ':5', '5:1:1', '1/0'])('"%s" is not a scale', (text) => {
    expect(parseDrawingScale(text)).toBeNull();
    expect(parsePlotScaleText(text)).toBeNull();
  });

  it('0 is Fit only where Fit is offered', () => {
    expect(parseDrawingScale('0')).toBeNull();
    expect(parseDrawingScale('0', { allowFit: true })).toBe(0);
    expect(parsePlotScaleText('0')).toBe(0);
  });

  it('inch scales are unchanged (they are not a 1:N text)', () => {
    expect(parseDrawingScale('1/4"=1\'-0"')).toBeNull();
  });
});

describe('5:1 is shown as 5:1', () => {
  it.each([...ENLARGED, ['1:1', 1], ['1:50', 50], ['1:12.5', 12.5], ['3:1', 1 / 3], ['3:1', 0.3333]] as Array<[string, number]>)('%s', (label, d) => {
    expect(formatDrawingScale(d)).toBe(label);
  });

  it('in the title block of a sheet and of a sheet with a 5:1 viewport', () => {
    const layout = sheetWith(0.2);
    expect(sheetScaleLabel({ ...layout, viewports: [], scale: 0.2 })).toBe('5:1');
    expect(sheetScaleLabel(layout)).toBe('5:1');
  });

  it('as the viewport name and in the title block on the canvas', () => {
    const doc = partDrawing();
    const layout = sheetWith(0.2);
    const view = { panX: 0, panY: 0, zoom: 1 };
    const shown = recordCanvas(1200, 900, layout, (ctx) => renderPaperSpaceLayout(ctx, 1200, 900, doc, layout, view));
    expect(shown.texts).toContain('Viewport 1 · 5:1');
    const printed = recordCanvas(1200, 900, layout, (ctx) => renderPaperSpaceLayout(ctx, 1200, 900, doc, layout));
    expect(printed.texts).not.toContain('Viewport 1 · 5:1');
    expect(printed.texts).toContain('5:1');
    expect(shown.texts).toContain('5:1');
    expect(shown.texts.join(' ')).not.toMatch(/1:0\.2/);
  });

  it('in the status bar, the Ribbon, the saved-sheet line and the F1 help', () => {
    for (const [name, src] of [['StatusBar', statusBarSource], ['Ribbon', ribbonSource]] as const) {
      expect(src, name).toMatch(/formatDrawingScale\(/);
      expect(src, name).not.toMatch(/>1:\{s\.annotativeScale|label=\{`1:\$\{/);
    }
    expect(appSource).not.toMatch(/scale: cfg\.scale > 0 \? `1:\$\{cfg\.scale\}`/);
    const mview = (steps: readonly string[]) => steps.find((s) => s.startsWith('MVIEW')) ?? '';
    const article = HELP_ARTICLES.find((a) => a.id === 'sheets-publish-package')!;
    expect(mview(article.steps)).toMatch(/5:1/);
    // Every language's F1 text says it too.
    const help = import.meta.glob('../../locales/help/*.json', { eager: true, import: 'default' }) as Record<string, { articles: Record<string, { steps: string[] }> }>;
    expect(Object.keys(help)).toHaveLength(13);
    for (const [file, json] of Object.entries(help)) {
      expect(json.articles['sheets-publish-package'].steps.join(' '), file).toMatch(/5:1/);
    }
  });
});

describe('MVIEW and CANNOSCALE read the typed scale and say what they did', () => {
  beforeAll(async () => { await loadAppLanguage('de'); await loadAppLanguage('da'); });
  const sheetDoc = () => {
    const doc = createBlankDocument('Detail', 'mm');
    return { ...doc, activeSpace: doc.layouts[0].id };
  };

  it.each([['5:1', 0.2, '5:1'], ['1/20', 20, '1:20'], ['0.2', 0.2, '5:1'], ['50', 50, '1:50'], ['2:1', 0.5, '2:1']] as Array<[string, number, string]>)(
    '"%s" makes the next viewport %s and says »%s«', (text, d, label) => {
      const sheet = sheetDoc();
      const start = startCommand('MVIEW', sheet, new Set()).nextState!;
      const res = handleCommandInput(start, text, sheet, null, 1);
      expect(res.nextState?.numbers?.[0]).toBeCloseTo(d, 12);
      expect(res.logs?.[0]).toBe(`MVIEW: New viewports will use scale ${label}.`);
      expect(res.nextState?.prompt).toContain(`MVIEW (${label})`);
      expect(commandPrompt(res.nextState!, 'da')).toContain(`(${label}): Klik på det første hjørne, eller skriv en målestok (50 = 1:50, 5:1 forstørrer)`);
      expect(commandPrompt(res.nextState!, 'de')).toContain(`(${label}): Erste Ecke anklicken oder Maßstab eingeben (50 = 1:50, 5:1 vergrößert)`);
      expect(commandHistoryLine(res.logs![0], 'da')).toBe(`MVIEW: Målestok for nye visningsvinduer er ${label}.`);
      const first = handleCommandPoint(res.nextState!, { x: 20, y: 40 }, sheet, 1).nextState!;
      const placed = handleCommandPoint(first, { x: 120, y: 140 }, sheet, 1);
      const after = placed.docPatch!(sheet).layouts[0];
      expect(after.viewports![0].scale).toBeCloseTo(d, 12);
      expect(placed.logs!.at(-1)).toContain(label);
    });

  it('"0,2" follows the comma choice of the command line: 5:1 with the decimal comma, a corner with x,y', () => {
    const sheet = sheetDoc();
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    const decimal = withTypedCommaMode('decimal', () => handleCommandInput(start, '0,2', sheet, null, 1));
    expect(decimal.result.nextState?.numbers?.[0]).toBeCloseTo(0.2, 12);
    expect(decimal.result.logs?.[0]).toBe('MVIEW: New viewports will use scale 5:1.');
    expect(decimal.readings).toEqual([{ raw: '0,2', as: 'number', value: 0.2 }]);
    // As x,y (the default, as in other CAD programs) it is the sheet point (0, 2): the first corner, not a scale.
    const point = handleCommandInput(start, '0,2', sheet, null, 1);
    expect(point.nextState?.step).toBe(1);
    expect(point.nextState?.basePoint).toEqual({ x: 0, y: 2 });
    expect(point.nextState?.numbers?.[0]).toBe(0);
    // A point with the decimal comma is typed with a semicolon.
    const semi = withTypedCommaMode('decimal', () => handleCommandInput(start, '12,5;20', sheet, null, 1)).result;
    expect(semi.nextState?.basePoint).toEqual({ x: 12.5, y: 20 });
  });

  it('the prompt says what a single number means and that 5:1 enlarges', () => {
    const sheet = sheetDoc();
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    const res = handleCommandInput(start, 'abc', sheet, null, 1);
    expect(res.nextState).toBe(start);
    expect(res.logs?.[0]).toMatch(/50 = 1:50/);
    expect(res.logs?.[0]).toMatch(/5:1/);
    expect(commandHistoryLine(res.logs![0], 'da')).toMatch(/5:1/);
  });

  it('an impossible scale gets an answer, never silence', () => {
    const sheet = sheetDoc();
    const start = startCommand('MVIEW', sheet, new Set()).nextState!;
    for (const text of ['5:0', '2:50', '0:1']) {
      const res = handleCommandInput(start, text, sheet, null, 1);
      expect(res.logs?.length, text).toBe(1);
      expect(res.nextState?.numbers?.[0] ?? 0, text).toBe(0);
    }
  });

  it('CANNOSCALE takes 5:1, offers the enlargements and shows 5:1', () => {
    const doc = createBlankDocument('Detail', 'mm');
    const start = startCommand('CANNOSCALE', doc, new Set()).nextState!;
    expect(start.options!.map((o) => o.label)).toEqual(expect.arrayContaining(['2:1', '5:1']));
    const res = handleCommandInput(start, '5:1', doc, null, 1);
    const next = res.docPatch!(doc);
    expect(next.settings.annotativeScale).toBeCloseTo(0.2, 12);
    expect(res.logs?.[0]).toBe('CANNOSCALE: Annotative scale set to 5:1.');
    const again = startCommand('CANNOSCALE', next, new Set()).nextState!;
    expect(again.prompt).toContain('Current 5:1');
    expect(commandPrompt(again, 'da')).toContain('Aktuel 5:1');
    expect(commandHistoryLine(res.logs![0], 'da')).toBe('CANNOSCALE: Annotativ skala sat til 5:1.');
    expect(handleCommandInput(start, 'abc', doc, null, 1).logs?.[0]).toMatch(/5:1/);
  });
});

function partDrawing(): CadDocument {
  const doc = createBlankDocument('Pin', 'mm');
  const base = { ...makeBaseProps(doc), color: MARK };
  const line = { ...base, id: 'pin', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity;
  const dim = {
    ...base, id: 'pin-dim', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
    p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 5, y: 6 },
  } as DimensionEntity;
  doc.entities = [line, dim];
  return doc;
}

function sheetWith(scale: number, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  const vp: PaperViewport = {
    id: 'vp1', x: 60, y: 80, width: 200, height: 150, camera: { x: 5, y: 2, zoom: 1 }, scale, locked: false, frozenLayers: [],
  };
  return {
    id: 'S1', name: 'Detail A', paperSize: 'A3', orientation: 'landscape', scale: 0, monochrome: false, showTitleBlock: true,
    title: 'PIN', author: '', drawingNumber: 'D-1', revision: '', viewports: [vp], paperEntities: [], ...extra,
  };
}

const withSheet = (doc: CadDocument, layout: LayoutConfig): CadDocument => ({ ...doc, layouts: [layout], activeSpace: layout.id });

/** Length in mm on paper of the 10 mm line (the only straight MARK stroke along x). */
function printedLineMm(bytes: Uint8Array): number {
  const lines = pdfStrokes(bytes).filter((s) => s.color === MARK && s.pts.length === 2 && Math.abs(s.pts[0].y - s.pts[1].y) < 0.01);
  return Math.max(...lines.map((s) => Math.abs(s.pts[1].x - s.pts[0].x)));
}

describe('the drawing is measured right at 5:1', () => {
  it('a 10 mm line is 50 mm on paper in every PDF way, the dimension still says 10 and the title block 5:1', () => {
    const doc = partDrawing();
    const layout = sheetWith(0.2);
    const full = withSheet(doc, layout);
    const plan = planBatchPdf([{ doc: full }], { ...BATCH_PDF_DEFAULTS, useDocLayoutSettings: true, includeAllLayouts: true });
    expect(plan.pages.map((p) => p.layout.viewports?.[0]?.scale)).toEqual([0.2]);
    const ways = {
      plot: exportDocumentToPdf(doc, layout),
      publish: exportMultiLayoutPdf(full, [layout.id]),
      exportAll: buildBatchPdfExport([{ doc: full }], 'merged', { ...BATCH_PDF_DEFAULTS, useDocLayoutSettings: true, includeAllLayouts: true }).bytes,
    };
    for (const [way, bytes] of Object.entries(ways)) {
      expect(printedLineMm(bytes), way).toBeCloseTo(50, 1);
      const texts = pdfTexts(bytes);
      expect(texts, way).toContain('5:1');
      expect(texts.join(' '), way).not.toMatch(/1:0\.2/);
      expect(texts.some((t) => /^10(\.0+)?$/.test(t)), `${way}: dimension text 10`).toBe(true);
    }
  });

  it('a sheet plotted at 5:1 without viewports prints the line 50 mm long', () => {
    const doc = partDrawing();
    const layout = sheetWith(0, { viewports: [], scale: 0.2 });
    const bytes = exportDocumentToPdf(doc, layout);
    expect(printedLineMm(bytes)).toBeCloseTo(50, 1);
    expect(pdfTexts(bytes)).toContain('5:1');
    const part = boxOf(pdfStrokes(bytes).filter((s) => s.color === MARK).map((s) => s.pts));
    expect(part.maxX - part.minX).toBeGreaterThan(49);
  });
});

describe('the scale is kept in .f2d, DXF and DWG, and old files are not changed', () => {
  it('.f2d: an old file with 0.2 opens as 5:1 and saves 0.2 again', () => {
    const doc = withSheet(partDrawing(), sheetWith(0.2, { scale: 0.2 }));
    const text = serializeProject(doc);
    const back = deserializeProject(text, 'Pin.f2d');
    expect(back.layouts[0].scale).toBe(0.2);
    expect(back.layouts[0].viewports![0].scale).toBe(0.2);
    expect(sheetScaleLabel(back.layouts[0])).toBe('5:1');
    expect(JSON.parse(serializeProject(back)).document.layouts[0].viewports[0].scale).toBe(0.2);
  });

  it('DXF: the viewport stays 5:1 and the title block field says 5:1', () => {
    const doc = withSheet(partDrawing(), sheetWith(0.2));
    const dxf = writeDxf(doc);
    // The title block field (a TEXT in the title block) is "5:1".
    expect(dxf).toMatch(/\n\s*1\r?\n5:1\r?\n/);
    expect(dxf).not.toMatch(/\n\s*1\r?\n1:0\.2\r?\n/);
    const back = parseDxf(dxf, 'Pin.dxf');
    const vps = back.layouts.flatMap((l) => l.viewports ?? []);
    expect(vps.map((v) => v.scale)).toEqual([0.2]);
    expect(sheetScaleLabel(back.layouts.find((l) => l.viewports?.length)!)).toBe('5:1');
  });

  it('DWG: the viewport stays 5:1 and the title block field says 5:1', async () => {
    const doc = withSheet(partDrawing(), sheetWith(0.2));
    const { bytes } = serializeDrawingDwg(doc);
    const back = (await parseDwg(bytes, 'Pin.dwg')).doc;
    const vps = back.layouts.flatMap((l) => l.viewports ?? []);
    expect(vps.map((v) => v.scale)).toEqual([0.2]);
    // Desk2D takes its own title block out again on opening (and DWG text is bit-packed), so the field is read in the
    // block both writers write; AutoCAD LT's console reads it in the file itself (RAPPORT).
    const written = withFileTitleBlocks(doc);
    const block = Object.values(written.blocks).find((b) => b.description === 'Desk2D title block')!;
    expect(block.entities.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toContain('5:1');
  });
});
