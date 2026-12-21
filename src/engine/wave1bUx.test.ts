import { describe, expect, it } from 'vitest';
import {
  applyAutoDarkenDocForPlot,
  buildOneShotGapFill,
  countPalePlotColors,
  createBlankDocument,
  createId,
  darkenLightPlotColor,
  detectFillArea,
  hexToRgb,
  makeBaseProps,
  maxSafeAutoHatchGap,
} from '@core/index';
import { handleCommandPoint, startCommand } from './commandRunner';
import { isToolPanelId } from '../components/ToolDock';
import { ARRAY_PREVIEW_CAP, computeArrayGhostPreview } from '../components/Wave1ToolPanels';

function makeRectWithGap(gapMm: number) {
  const doc = createBlankDocument('GapTest');
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: createId('l'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: createId('l'), type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 80 } },
    { ...base, id: createId('l'), type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } },
    // Left edge leaves an exact `gapMm` opening at the bottom-left corner
    { ...base, id: createId('l'), type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: gapMm } },
  ];
  return doc;
}

describe('UX Wave 1B — Hatch gap repair, Array live ghost preview, Plot auto-darken & ToolDock routing', () => {
  it('measures a small 0.6 mm Hatch gap, offers safe one-shot bridge, and keeps permanent HPGAPTOL unchanged', () => {
    const doc = makeRectWithGap(0.6);
    expect(doc.settings.hatchGapTolerance ?? 0).toBe(0);

    const miss = detectFillArea(doc, { x: 50, y: 40 });
    expect(miss.loops).toBeNull();
    if (miss.loops !== null) throw new Error('expected miss');
    expect(miss.leakPoints.length).toBeGreaterThanOrEqual(2);
    expect(miss.measuredGap).toBeCloseTo(0.6, 2);
    expect(miss.canAutoBridge).toBe(true);
    expect(miss.suggestedTol).toBeGreaterThanOrEqual(0.6);
    expect(miss.suggestedTol!).toBeLessThanOrEqual(maxSafeAutoHatchGap('mm'));

    // One-shot bridge creates the hatch cleanly without mutating permanent doc.settings.hatchGapTolerance
    const built = buildOneShotGapFill(doc, {
      command: 'HATCH',
      point: { x: 50, y: 40 },
      gapTolerance: miss.suggestedTol!,
    });
    expect(built).not.toBeNull();
    expect(built!.entity.type).toBe('hatch');
    expect(built!.loopCount).toBe(1);
    expect(doc.settings.hatchGapTolerance ?? 0).toBe(0);
  });

  it('refuses auto-bridge on a large architectural doorway opening (> safety cap)', () => {
    const doc = makeRectWithGap(60); // 60 mm > 25 mm cap
    const miss = detectFillArea(doc, { x: 50, y: 40 });
    expect(miss.loops).toBeNull();
    if (miss.loops !== null) throw new Error('expected miss');
    expect(miss.canAutoBridge).toBe(false);
    expect(miss.suggestedTol).toBeNull();
  });

  it('emits plain-language outcome + hatchGapRepair (zero raw HPGAPTOL jargon) when HATCH clicks an open shape', () => {
    const doc = makeRectWithGap(0.8);
    const started = startCommand('HATCH', doc, new Set());
    expect(started.nextState).not.toBeNull();
    const res = handleCommandPoint(started.nextState!, { x: 50, y: 40 }, doc, 5);
    expect(res.outcome).toBeDefined();
    expect(res.outcome!.persistent).toBe(true);
    expect(res.outcome!.tone).toBe('warn');
    expect(res.outcome!.summary).not.toMatch(/HPGAPTOL/i);
    expect(res.outcome!.gapPoints?.length).toBeGreaterThan(0);
    expect(res.outcome!.hatchGapRepair?.canAutoBridge).toBe(true);
  });

  it('computes non-mutating Array ghost previews for Rect/Polar/Path and caps huge arrays at 250 copies', () => {
    const doc = createBlankDocument('ArrayPreview');
    const base = makeBaseProps(doc);
    const circle = { ...base, id: 'c1', type: 'circle' as const, center: { x: 0, y: 0 }, radius: 5 };
    const pathLine = { ...base, id: 'p1', type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 } };
    doc.entities = [circle, pathLine];
    const sel = new Set(['c1']);

    const rect = computeArrayGhostPreview(doc, sel, { kind: 'rect', rows: 2, cols: 3, rowSp: 20, colSp: 20 });
    expect(rect.totalCopies).toBe(5);
    expect(rect.ghosts).toHaveLength(5);
    expect(rect.truncated).toBe(false);

    const polar = computeArrayGhostPreview(doc, sel, { kind: 'polar', center: { x: 50, y: 0 }, count: 6, fillDeg: 360, rotateItems: true });
    expect(polar.totalCopies).toBe(5);
    expect(polar.ghosts).toHaveLength(5);

    const path = computeArrayGhostPreview(doc, sel, { kind: 'path', pathId: 'p1', pathMode: 'count', pathVal: 5, pathAlign: true });
    expect(path.totalCopies).toBe(4);
    expect(path.ghosts).toHaveLength(4);

    // Huge 20x20 rectangular array is strictly capped at 250 ghosts for 120 FPS
    const huge = computeArrayGhostPreview(doc, sel, { kind: 'rect', rows: 20, cols: 20, rowSp: 15, colSp: 15 });
    expect(huge.totalCopies).toBe(399);
    expect(huge.ghosts.length).toBe(ARRAY_PREVIEW_CAP);
    expect(huge.truncated).toBe(true);
    expect(doc.entities).toHaveLength(2); // strictly non-mutating
  });

  it.each([[1, 8], [2, 8], [1, 251], [2, 127]])('counts only copies when editing %i originals at %i positions', (sources, count) => {
    const doc = createBlankDocument('Polar');
    const originals = Array.from({ length: sources }, (_, i) => ({
      ...makeBaseProps(doc), id: 'src' + i, type: 'circle' as const, center: { x: 90 + 25 * i, y: 0 }, radius: 9,
    }));
    doc.entities = originals;
    const ids = new Set(originals.map(e => e.id));
    const params = { kind: 'polar' as const, center: { x: 0, y: 0 }, count, fillDeg: 360, rotateItems: true };
    const create = computeArrayGhostPreview(doc, ids, params);
    const initial = computeArrayGhostPreview(doc, ids, { ...params, count: 6 });
    const arrayMeta = { arrayId: 'polar', kind: params.kind, center: params.center, count: 6, fillAngleDeg: 360, rotateItems: true, sourceIds: [...ids] };
    doc.entities = [...initial.ghosts, ...originals].map(e => ({ ...e, arrayMeta }));
    const edit = computeArrayGhostPreview(doc, new Set(), params, 'polar');
    expect(edit.totalCopies).toBe((count - 1) * sources);
    expect(edit.totalCopies).toBe(create.totalCopies);
    expect(edit.truncated).toBe(create.truncated);
    expect(edit.ghosts).toHaveLength(create.ghosts.length);
    expect(edit.ghosts.every(e => !ids.has(e.id))).toBe(true);
    expect(doc.entities).toHaveLength(6 * sources);
  });

  it('darkens pale yellow/cyan plot colors for white paper while keeping hue and leaving dark colors untouched', () => {
    const yellowDark = darkenLightPlotColor('#facc15');
    const rgb = hexToRgb(yellowDark)!;
    const luma = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    expect(luma).toBeLessThan(130);
    expect(rgb[0]).toBeGreaterThan(rgb[2] + 40); // keeps yellow/ochre hue

    expect(darkenLightPlotColor('#e6edf3')).toBe('#111827');
    expect(darkenLightPlotColor('#2563eb')).toBe('#2563eb');

    const doc = createBlankDocument('PlotColors');
    const beforePale = countPalePlotColors(doc);
    doc.layers.push({
      name: 'NOTES_YELLOW',
      color: '#facc15',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    expect(countPalePlotColors(doc)).toBe(beforePale + 1);
    const plotDoc = applyAutoDarkenDocForPlot(doc);
    expect(plotDoc.layers.find((l) => l.name === 'NOTES_YELLOW')!.color).toBe(yellowDark);
    expect(doc.layers.find((l) => l.name === 'NOTES_YELLOW')!.color).toBe('#facc15'); // original untouched
  });

  it('routes array, qselect, and trace to modeless ToolDock panels', () => {
    expect(isToolPanelId('array')).toBe(true);
    expect(isToolPanelId('qselect')).toBe(true);
    expect(isToolPanelId('trace')).toBe(true);
    expect(isToolPanelId('plot')).toBe(false);
  });
});
