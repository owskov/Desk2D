import { describe, expect, it } from 'vitest';
import { createDefaultLayouts, type LayoutConfig } from './types';
import { sheetUpdateForPlot, bindPlotMemory, pickPlotChoiceFields, PlotChoiceMemory } from './plotChoices';

// pdf-dialog-skriftfelt-02 (K3): the PDF dialog's choices per drawing, on every way back to the dialog.

const sheet = (over: Partial<LayoutConfig> = {}): LayoutConfig => ({ ...createDefaultLayouts('mm')[0], ...over });
const chosen = (base: LayoutConfig) => ({
  fields: pickPlotChoiceFields({ ...base, paperSize: 'A4', orientation: 'portrait', scale: 50, monochrome: true, showTitleBlock: false, title: 'PLATE' }),
  scaleText: '1:50',
});

describe('PDF dialog choices per drawing', () => {
  it('offers only changed page settings, and never uses a sheet draft for model output', () => {
    const m = new PlotChoiceMemory();
    const a = bindPlotMemory(m, { tabId: 'A' });
    const defaults = sheet({ title: 'Plate', scale: 1 });
    a.remember(defaults, chosen(defaults));
    expect(a.modelOutput()).toBeUndefined();
    expect(sheetUpdateForPlot({ ...defaults, viewports: [], paperEntities: [] }, defaults)).toBeUndefined();
    for (const change of [{ showTitleBlock: false }, { scale: 2 }, { paperSize: 'A4' as const }, { monochrome: true }]) {
      const cfg = { ...defaults, ...change };
      expect(sheetUpdateForPlot(cfg, defaults)).toBe(cfg);
    }
  });

  it('the same tab gets them back on every opening; another tab never does', () => {
    const m = new PlotChoiceMemory();
    const a = { tabId: 'A', fileName: 'Plate.dxf' };
    const s = sheet();
    m.remember(a, s, chosen(s));
    expect(m.recall(a, s)).toMatchObject({ from: 'tab', choices: { scaleText: '1:50', fields: { paperSize: 'A4', scale: 50, showTitleBlock: false } } });
    expect(m.recall({ tabId: 'B' }, s)).toBeNull();
    expect(m.recall({ tabId: 'B', fileName: 'Other.dxf' }, s)).toBeNull();
    // Another drawing of the same name while this one is still open: not the same drawing.
    m.syncTabs([a, { tabId: 'B', fileName: 'Plate.dxf' }]);
    expect(m.recall({ tabId: 'B', fileName: 'Plate.dxf' }, s)).toBeNull();
  });

  it('closed and opened again (same file name), the choices come back marked as from the file', () => {
    const m = new PlotChoiceMemory();
    const s = sheet();
    m.remember({ tabId: 'A', fileName: 'Plate.dxf' }, s, chosen(s));
    m.syncTabs([]);
    expect(m.recall({ tabId: 'C', fileName: 'plate.DXF' }, s)).toMatchObject({ from: 'file', fileName: 'Plate.dxf', choices: { scaleText: '1:50' } });
    // A new drawing without a file is forgotten when closed.
    const n = new PlotChoiceMemory();
    n.remember({ tabId: 'N' }, s, chosen(s));
    n.syncTabs([]);
    expect(n.recall({ tabId: 'N2' }, s)).toBeNull();
  });

  it('each sheet keeps its own; a sheet changed elsewhere (Page Setup, Undo) wins', () => {
    const m = new PlotChoiceMemory();
    const tab = { tabId: 'A' };
    const s1 = sheet({ id: 's1', name: 'FRONT' });
    const s2 = sheet({ id: 's2', name: 'SIDE' });
    m.remember(tab, s1, chosen(s1));
    expect(m.recall(tab, s2)).toBeNull();
    expect(m.recall(tab, s1)?.choices.fields.paperSize).toBe('A4');
    // Page Setup changed the sheet to A2 afterwards: the sheet's own A2 is shown.
    expect(m.recall(tab, { ...s1, paperSize: 'A2' })).toBeNull();
    // Update Layout Sheet saved exactly these choices: they still come back (with the scale as typed).
    expect(m.recall(tab, { ...s1, ...chosen(s1).fields })?.choices.scaleText).toBe('1:50');
  });

  it('only page choices are kept, never the sheet\'s viewports or objects', () => {
    const s = sheet({ viewports: [{ id: 'v', x: 0, y: 0, width: 10, height: 10, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [] }] as unknown as LayoutConfig['viewports'], paperEntities: [] });
    const f = pickPlotChoiceFields(s);
    expect(f).not.toHaveProperty('viewports');
    expect(f).not.toHaveProperty('paperEntities');
    expect(f).not.toHaveProperty('id');
  });

  it('a completed model PDF belongs only to its open tab, even for the same file name', () => {
    const m = new PlotChoiceMemory();
    const h = bindPlotMemory(m, { tabId: 'A', fileName: 'platine.dxf' });
    expect(h.modelOutput()).toBeUndefined();
    h.setModelOutput(sheet({ showTitleBlock: true }));
    expect(h.modelOutput()?.showTitleBlock).toBe(true);
    expect(bindPlotMemory(m, { tabId: 'B', fileName: 'other.dxf' }).modelOutput()).toBeUndefined();
    m.syncTabs([]);
    expect(bindPlotMemory(m, { tabId: 'C', fileName: 'platine.dxf' }).modelOutput()).toBeUndefined();
  });

  it('offers a closed file draft only to a later opening, never an already open peer', () => {
    const m = new PlotChoiceMemory();
    const a = { tabId: 'A', fileName: 'Plan.f2d' };
    const b = { ...a, tabId: 'B' };
    const c = { ...a, tabId: 'C' };
    const s = sheet();
    m.syncTabs([a, b]);
    m.remember(a, s, chosen(s));
    m.syncTabs([b]);
    expect(m.recall(b, s)).toBeNull();
    m.syncTabs([b, c]);
    expect(m.recall(c, s)).toMatchObject({ from: 'file', fileName: 'Plan.f2d' });
    m.forget(c, s);
    expect(m.recall(c, s)).toBeNull();
  });

  it('does not give a new sheet the draft of a renamed sheet', () => {
    const m = new PlotChoiceMemory();
    const a = { tabId: 'A' };
    const s = sheet({ name: 'Front' });
    m.remember(a, s, chosen(s));
    expect(m.recall(a, { ...s, name: 'Back' })).toBeNull();
    expect(m.recall(a, { ...s, id: 'new-front' })).toBeNull();
  });

  it('Use the defaults forgets the choices for this sheet, also those of the closed file', () => {
    const m = new PlotChoiceMemory();
    const s = sheet();
    m.remember({ tabId: 'A', fileName: 'Plate.dxf' }, s, chosen(s));
    m.syncTabs([]);
    const c = { tabId: 'C', fileName: 'Plate.dxf' };
    expect(m.recall(c, s)).not.toBeNull();
    m.forget(c, s);
    expect(m.recall(c, s)).toBeNull();
  });

  it('never keeps tiledPrint across openings, keeps paper/orientation/scale separate from tileScale, and lets sheet tiledPrint changes win', () => {
    const m = new PlotChoiceMemory();
    const tab = { tabId: 'A', fileName: 'Plan.dxf' };
    const s = sheet({ tiledPrint: undefined, scale: 0 });
    const fields = pickPlotChoiceFields({
      ...s,
      paperSize: 'A4',
      orientation: 'portrait',
      scale: 50,
      tiledPrint: true,
      tileScale: 2,
      tileOverlapMm: 15,
    });
    expect(fields).not.toHaveProperty('tiledPrint');
    expect(fields.scale).toBe(50);

    m.remember(tab, s, { fields, scaleText: '1:50' });
    const recalled = m.recall(tab, s);
    expect(recalled).not.toBeNull();
    expect(recalled?.choices.fields).not.toHaveProperty('tiledPrint');
    expect(recalled?.choices.fields.paperSize).toBe('A4');
    expect(recalled?.choices.fields.orientation).toBe('portrait');
    expect(recalled?.choices.fields.scale).toBe(50);
    expect(recalled?.choices.scaleText).toBe('1:50');

    // Download saved the non-tiled choices onto the sheet (setting tiledPrint: false where it was undefined):
    // recall still matches and keeps the typed scaleText.
    expect(m.recall(tab, { ...s, ...fields, tiledPrint: false })?.choices.scaleText).toBe('1:50');

    // Sheet's own tiledPrint changed elsewhere (e.g. Update Layout Sheet / Page Setup): the sheet wins.
    expect(m.recall(tab, { ...s, tiledPrint: true })).toBeNull();
    expect(m.recall(tab, { ...s, ...fields, tiledPrint: true })).toBeNull();
  });
});
