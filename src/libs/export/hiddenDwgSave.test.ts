import { describe, expect, it } from 'vitest';
import { createFloorPlanSample } from '@core/index';
import { firstHiddenDwg, hiddenDwgObjects, hiddenDwgOptions, hiddenDwgWarning } from './hiddenDwgSave';
import { deserializeProject, serializeProject } from './projectIO';

function desksHidden() {
  const doc = createFloorPlanSample();
  for (const e of doc.entities) if (e.type === 'insert' && e.blockName === 'WORKSTATION') e.visible = false;
  return doc;
}

describe('DWG save preflight', () => {
  it('distinguishes hidden references from off and frozen layers without changing the source', () => {
    const doc = desksHidden();
    doc.layers.find(l => l.name === 'DIMENSIONS')!.visible = false;
    doc.layers.find(l => l.name === 'A-FURN')!.frozen = true;
    const before = structuredClone(doc);
    expect(hiddenDwgObjects(doc)).toBe(2);
    expect(doc).toEqual(before);
    const restored = deserializeProject(serializeProject(doc));
    expect(hiddenDwgObjects(restored)).toBe(2);
    for (const e of restored.entities) e.visible = true;
    expect(hiddenDwgObjects(restored)).toBe(0);
    expect(restored.layers.find(l => l.name === 'DIMENSIONS')!.visible).toBe(false);
    expect(restored.layers.find(l => l.name === 'A-FURN')!.frozen).toBe(true);
  });

  it('checks the actual Save All selection including same-name tabs and default formats', () => {
    const doc = desksHidden();
    const sourceFileName = 'Plan.DWG';
    const tabs = [
      { doc: createFloorPlanSample(), sourceFileName, dirty: true },
      { doc, sourceFileName, dirty: false },
      { doc, sourceFileName: 'Plan.f2d', dirty: true },
      { doc, sourceFileName: 'Plan.dxf', dirty: true },
      { doc, dirty: true },
    ];
    expect(firstHiddenDwg(tabs, 'f2d')).toEqual({ index: 1, count: 2 });
    expect(firstHiddenDwg(tabs, 'dwg', true)).toEqual({ index: 4, count: 2 });
    expect(firstHiddenDwg(tabs, 'dxf', true)).toBeNull();
  });

  it('explains both omission and remaining block data before any copy', () => {
    expect(hiddenDwgWarning('A', 1, 'en')).toContain('1 hidden object.');
    expect(hiddenDwgWarning('A', 2, 'da')).toContain('2 skjulte objekter');
    expect(hiddenDwgWarning('A', 2, 'da')).toContain('blokdefinitioner');
    expect(hiddenDwgOptions('da')).toContain('Vis alle i Model');
    expect(hiddenDwgOptions('en')).toContain('.f2d');
  });
});
