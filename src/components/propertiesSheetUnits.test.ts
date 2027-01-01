// An object on a sheet is measured in sheet mm, also in an inch or foot drawing. Properties read 2" there as 2 mm.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBlankDocument, setActiveInputUnits, type CadDocument, type CadEntity } from '@core/index';
import { commitNumberDraft } from './numberInputModel';

type Field = { 'aria-label'?: string; angle?: boolean; drawingLength?: boolean; refuseUnitMarks?: boolean };
const fields = vi.hoisted(() => [] as Field[]);
vi.mock('./NumberInput', async (load) => ({
  ...(await load<typeof import('./NumberInput')>()),
  CommitNumberInput: (props: Field) => { fields.push(props); return null; },
}));
import { PropertiesPanel } from './PropertiesPanel';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const text = (id: string) => ({ ...base, id, type: 'text', position: { x: 10, y: 20 }, text: 'A', height: 3.5, rotation: 0 }) as CadEntity;
const circle = { ...base, id: 'c', type: 'circle', center: { x: 10, y: 20 }, radius: 5 } as CadEntity;

/** What the field `label` saves for `typed` when `entities` are selected on the sheet or in Model Space. */
function saved(units: 'in' | 'ft' | 'mm', onSheet: boolean, entities: CadEntity[], label: string, typed: string): number | null {
  const doc: CadDocument = createBlankDocument('X', units);
  if (onSheet) {
    doc.layouts[0].paperEntities = entities;
    doc.activeSpace = doc.layouts[0].id;
  } else doc.entities = entities;
  setActiveInputUnits(units);
  fields.length = 0;
  renderToStaticMarkup(createElement(PropertiesPanel, {
    doc, selectedIds: new Set(entities.map((e) => e.id)), onUpdateEntities() {}, onSelectIds() {}, onClose() {},
  }));
  const field = fields.find((f) => f['aria-label'] === label);
  expect(field, `${label} is shown`).toBeDefined();
  // A mark that is dropped while typing would leave 1 of 1'. On a sheet the field must keep it until it is refused.
  expect(field!.refuseUnitMarks).toBe(onSheet);
  return commitNumberDraft(typed, field!.angle, field!.drawingLength);
}

beforeEach(() => { fields.length = 0; });
afterEach(() => setActiveInputUnits(null));

describe.each(['in', 'ft', 'mm'] as const)('lengths typed in Properties, drawing in %s', (units) => {
  it.each([
    ['one text', 'Height', [text('a')]], ['one text', 'Pos X', [text('a')]], ['a circle', 'Radius', [circle]],
    ['two texts', 'Height', [text('a'), text('b')]],
  ] as Array<[string, string, CadEntity[]]>)('on a sheet: %s, %s takes sheet mm and refuses unit marks', (_name, label, entities) => {
    expect(saved(units, true, entities, label, '5')).toBe(5);
    expect(saved(units, true, entities, label, '2.5')).toBe(2.5);
    for (const typed of ['2"', "1'", `1'-2"`, '2″']) expect(saved(units, true, entities, label, typed), typed).toBeNull();
  });
});

it('Model Space still takes feet and inches in an inch and a foot drawing', () => {
  expect(saved('in', false, [text('a')], 'Height', `1'-2"`)).toBe(14);
  expect(saved('ft', false, [circle], 'Radius', '6"')).toBe(0.5);
  expect(saved('in', false, [text('a'), text('b')], 'Height', '2"')).toBe(2);
});

it.each(['in', 'ft', 'mm'] as const)('measurements of an object on a sheet are shown in mm, drawing in %s', (units) => {
  const doc: CadDocument = createBlankDocument('X', units);
  const html = (activeSpace: string) => renderToStaticMarkup(createElement(PropertiesPanel, {
    doc: { ...doc, activeSpace }, selectedIds: new Set(['c']), onUpdateEntities() {}, onSelectIds() {}, onClose() {},
  }));
  doc.entities = [circle];
  doc.layouts[0].paperEntities = [circle];
  expect(html(doc.layouts[0].id)).toMatch(/Measurements \(mm\).*78\.5\d* mm²/);
  expect(html('model')).toMatch(new RegExp(`Measurements \\(${units}\\).*78\\.5\\d* ${units}²`));
});
