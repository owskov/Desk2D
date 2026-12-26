import { describe, expect, it } from 'vitest';
import { createDefaultLayouts, type LayoutConfig } from './types';
import { bindPlotMemory, pickPlotChoiceFields, PlotChoiceMemory } from './plotChoices';

// pdf-dialog-skriftfelt-02 (K3): the PDF dialog's choices per drawing, on every way back to the dialog.

const sheet = (over: Partial<LayoutConfig> = {}): LayoutConfig => ({ ...createDefaultLayouts('mm')[0], ...over });
const chosen = (base: LayoutConfig) => ({
  fields: pickPlotChoiceFields({ ...base, paperSize: 'A4', orientation: 'portrait', scale: 50, monochrome: true, showTitleBlock: false, title: 'PLATE' }),
  scaleText: '1:50',
});

describe('PDF dialog choices per drawing', () => {
  it('passes printed choices to Publish without replacing sheet geometry or publishing cancelled edits', () => {
    const m = new PlotChoiceMemory();
    const a = bindPlotMemory(m, { tabId: 'A' });
    const s = sheet();
    const original = structuredClone(s);
    a.remember(s, chosen(s));
    expect(a.forPublish(s)).toBe(s);
    const defaults = { ...s, title: 'Plate' };
    a.setOutput(s, defaults, defaults);
    expect(a.forPublish(s)).toBe(s);
    a.setOutput(s, chosen(s).fields, defaults);
    a.remember(s, { ...chosen(s), fields: { paperSize: 'A2' } });
    const updated = { ...s, paperEntities: [] };
    expect(a.forPublish(updated)).toMatchObject({ paperSize: 'A4', scale: 50 });
    expect(a.forPublish(updated).paperEntities).toBe(updated.paperEntities);
    expect(a.forPublish({ ...s, paperSize: 'A1' }).paperSize).toBe('A1');
    expect(bindPlotMemory(m, { tabId: 'B' }).forPublish(s)).toBe(s);
    expect(s).toEqual(original);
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

  it('a drawing without sheets: one title-block choice for the PDF dialog and Publish PDF, kept by file name', () => {
    const m = new PlotChoiceMemory();
    const h = bindPlotMemory(m, { tabId: 'A', fileName: 'platine.dxf' });
    expect(h.modelTitleBlock()).toBeUndefined();
    h.setModelTitleBlock(true);
    expect(bindPlotMemory(m, { tabId: 'A', fileName: 'platine.dxf' }).modelTitleBlock()).toBe(true);
    expect(bindPlotMemory(m, { tabId: 'B', fileName: 'other.dxf' }).modelTitleBlock()).toBeUndefined();
    m.syncTabs([]);
    expect(bindPlotMemory(m, { tabId: 'C', fileName: 'platine.dxf' }).modelTitleBlock()).toBe(true);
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
});
