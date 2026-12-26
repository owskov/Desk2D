import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadUnit, type DimStyle, type DimensionEntity, type InsertEntity } from './types';
import { clipboardUnitsOf, planPasteUnits, scalePayloadForUnits } from './pasteUnits';
import { addPastedTables, collectCopyTables } from './pasteTables';
import { fitIncomingTableNames } from './tableNames';
import { computeDimensionGeometry } from './entityOps';

// indsaet-tommer-rest-01 (finde-fejl-20261226-0600 nr. 6): COPYCLIP from an inch drawing and PASTEORIG into an mm
// drawing gave a 101.6 mm line the text "101.600 in [2580.640 mm]". The answer key was written from the units before
// the code was read: 4 in = 101.6 mm = 10.16 cm = 0.1016 m.

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;

/** The paste of App.tsx (pasteClipboardPayload) without the UI: same functions, same order. */
function paste(source: CadDocument, target: CadDocument): CadDocument {
  const ents = source.entities;
  const payload = { entities: ents, ...collectCopyTables(source, ents), units: clipboardUnitsOf(source.settings, 'src') };
  const plan = planPasteUnits(payload.units, target.settings, 'dst');
  const incoming = fitIncomingTableNames(target, scalePayloadForUnits(payload, plan.factor)).incoming;
  return { ...target, ...addPastedTables(target, incoming), entities: [...target.entities, ...incoming.entities] };
}

const workshop = (units: CadUnit): DimStyle => {
  const d = createBlankDocument('S', units).dimStyle;
  return units === 'in'
    ? { ...d, name: 'Workshop', textHeight: 0.125, arrowSize: 0.125, precision: 3, unitSuffix: ' in', altUnits: true, altScale: 25.4, altSuffix: ' mm' }
    : { ...d, name: 'Workshop', textHeight: 3, arrowSize: 3, precision: 2, unitSuffix: ' mm', altUnits: true, altScale: 1 / 25.4, altSuffix: ' in' };
};

function drawingWithDim(units: CadUnit, length: number, style: DimStyle, dimExtra: Partial<DimensionEntity> = {}): CadDocument {
  const doc = createBlankDocument('Src', units);
  const dim: DimensionEntity = {
    ...base, id: 'd1', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: length, y: 0 },
    textPos: { x: 0, y: -length / 5 }, styleName: style.name, ...dimExtra,
  } as DimensionEntity;
  return { ...doc, dimStyles: [...(doc.dimStyles ?? []), style], entities: [dim] };
}

const dimOf = (doc: CadDocument) => doc.entities.find((e) => e.type === 'dimension') as DimensionEntity;
const label = (doc: CadDocument) => computeDimensionGeometry(dimOf(doc), doc).label;
const value = (doc: CadDocument) => computeDimensionGeometry(dimOf(doc), doc).value;

describe('a dimension pasted into a drawing with other units states its real length in that drawing', () => {
  it('reproduces the finding: 4 in pasted into mm measures 101.6 and says so in mm, inches in brackets', () => {
    const out = paste(drawingWithDim('in', 4, workshop('in')), createBlankDocument('Metric1', 'mm'));
    expect(value(out)).toBeCloseTo(101.6, 9);
    expect(label(out)).toBe('101.600  mm [4.000  in]');
  });

  it('the source drawing still reads 4.000 in [101.600 mm]', () => {
    const src = drawingWithDim('in', 4, workshop('in'));
    expect(label(src)).toBe('4.000  in [101.600  mm]');
  });

  it('mm → inch is the same rule the other way', () => {
    const out = paste(drawingWithDim('mm', 101.6, workshop('mm')), createBlankDocument('Imp', 'in'));
    expect(value(out)).toBeCloseTo(4, 12);
    expect(label(out)).toBe('4.00  in [101.60  mm]');
  });

  it.each<[CadUnit, CadUnit, number, string]>([
    ['in', 'cm', 10.16, '10.160  cm [101.600  mm]'],
    ['in', 'm', 0.1016, '0.102  m [101.600  mm]'],
    ['mm', 'cm', 10.16, '10.16  cm [4.00  in]'],
    ['mm', 'm', 0.1016, '0.10  m [4.00  in]'],
    ['cm', 'in', 4, '4.00  in [10.16  cm]'],
    ['m', 'in', 4, '4.000  in [0.102  m]'],
  ])('%s → %s: the number and both units are right (%s)', (from, to, real, text) => {
    // A style in the source unit with the other drawing's unit in brackets.
    const alt: CadUnit = from === 'in' ? 'mm' : 'in';
    const style: DimStyle = {
      ...createBlankDocument('S', from).dimStyle, name: 'Workshop', precision: from === 'mm' || from === 'cm' ? 2 : 3,
      unitSuffix: ` ${from}`, altUnits: true, altScale: MM[from] / MM[alt], altSuffix: ` ${alt}`,
    };
    const length = (real * MM[to]) / MM[from];
    const target = createBlankDocument('T', to);
    if (from === 'in' && (to === 'cm' || to === 'm')) target.dimStyle.precision = 3;
    const out = paste(drawingWithDim(from, length, style), target);
    expect(value(out)).toBeCloseTo(real, 9);
    expect(label(out)).toBe(text);
  });

  it.each([
    ['cm', undefined, '10.16  cm [101.60  mm]'],
    ['m', undefined, '0.10  m [101.60  mm]'],
    ['cm', 4, '10.1600  cm [101.6000  mm]'],
    ['m', 5, '0.10160  m [101.60000  mm]'],
  ] as const)('uses the receiving %s precision (%s) without swapping units', (unit, precision, text) => {
    const target = createBlankDocument('T', unit);
    if (precision !== undefined) target.dimStyle.precision = precision;
    const before = structuredClone(target.dimStyle);
    const out = paste(drawingWithDim('in', 4, workshop('in')), target);
    expect(label(out)).toBe(text);
    expect(value(out) * MM[unit]).toBeCloseTo(101.6, 9);
    expect(out.dimStyle).toEqual(before);
  });

  it('swaps the two precisions without changing the receiving style', () => {
    const target = createBlankDocument('T', 'mm');
    target.dimStyle.precision = 5;
    const out = paste(drawingWithDim('in', 4, { ...workshop('in'), altPrecision: 1 }), target);
    expect(label(out)).toBe('101.6  mm [4.000  in]');
    expect(out.dimStyle.precision).toBe(5);
  });

  it('inherits the swapped precision when only the tolerance is overridden', () => {
    const src = drawingWithDim('in', 4, { ...workshop('in'), altPrecision: 4 }, {
      styleOverrides: { toleranceMode: 'symmetrical', toleranceUpper: 0.01 },
    });
    expect(label(paste(src, createBlankDocument('T', 'mm')))).toBe('101.6000  mm ±0.2540 [4.000  in]');
  });

  it('a style without a unit label keeps its plain number, now in the receiving unit', () => {
    const style: DimStyle = { ...createBlankDocument('S', 'in').dimStyle, name: 'Plain', precision: 2, unitSuffix: '' };
    const out = paste(drawingWithDim('in', 4, style), createBlankDocument('T', 'mm'));
    expect(label(out)).toBe('101.60');
  });

  it('DIMPOST labels and an inch mark follow too', () => {
    const style: DimStyle = { ...createBlankDocument('S', 'in').dimStyle, name: 'Post', precision: 3, dimPost: 'CA. <>"', altUnits: true, altScale: 25.4, altPost: '[] mm' };
    const out = paste(drawingWithDim('in', 4, style), createBlankDocument('T', 'mm'));
    expect(label(out)).toBe('CA. 101.600mm [4.000 "]');
  });

  it('tolerances and rounding are written in the shown unit and follow it', () => {
    const style: DimStyle = { ...workshop('in'), toleranceMode: 'symmetrical', toleranceUpper: 0.01, roundOff: 0.005 };
    const out = paste(drawingWithDim('in', 4, style), createBlankDocument('T', 'mm'));
    expect(label(out)).toBe('101.600  mm ±0.254 [4.000  in]');
  });

  it('a style that shows inches in an mm drawing through DIMLFAC keeps showing inches', () => {
    const style: DimStyle = { ...createBlankDocument('S', 'mm').dimStyle, name: 'InchView', precision: 3, unitSuffix: 'in', linearFactor: 1 / 25.4 };
    const src = drawingWithDim('mm', 101.6, style);
    expect(label(src)).toBe('4.000 in');
    const out = paste(src, createBlankDocument('T', 'in'));
    expect(value(out)).toBeCloseTo(4, 12);
    expect(label(out)).toBe('4.000 in');
  });

  it('a style of the same name in the receiving drawing is the drawing\'s own, and its text follows that style', () => {
    const target = createBlankDocument('T', 'mm');
    const own: CadDocument = { ...target, dimStyles: [...(target.dimStyles ?? []), workshop('mm')] };
    const out = paste(drawingWithDim('in', 4, workshop('in')), own);
    expect(out.dimStyles?.filter((s) => s.name === 'Workshop')).toEqual([workshop('mm')]);
    expect(value(out)).toBeCloseTo(101.6, 9);
    expect(label(out)).toBe('101.60  mm [4.00  in]');
  });

  it('own values on one dimension: its overrides follow, its typed text stays as typed', () => {
    const plain: DimStyle = { ...createBlankDocument('S', 'in').dimStyle, name: 'Plain', precision: 3, unitSuffix: '' };
    const over = paste(drawingWithDim('in', 4, plain, {
      styleOverrides: { dimPost: '<> in', altUnits: true, altScale: 25.4, altPost: '[] mm', textHeight: 0.125, toleranceMode: 'symmetrical', toleranceUpper: 0.01 },
    }), createBlankDocument('T', 'mm'));
    expect(label(over)).toBe('101.600 ±0.254 mm [4.000 in]');
    expect(dimOf(over).styleOverrides?.textHeight).toBeCloseTo(3.175, 12);
    const typed = paste(drawingWithDim('in', 4, plain, { textOverride: 'Ø4" bore' }), createBlankDocument('T', 'mm'));
    expect(dimOf(typed).textOverride).toBe('Ø4" bore');
    expect(value(typed)).toBeCloseTo(101.6, 9);
  });

  it('a dimension inside a pasted block follows the same rule', () => {
    const src = drawingWithDim('in', 4, workshop('in'), { styleOverrides: { altPrecision: 1 } });
    const blockDoc: CadDocument = {
      ...src,
      blocks: { ...src.blocks, PLATE: { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: src.entities } },
      entities: [{ ...base, id: 'i1', type: 'insert', blockName: 'PLATE', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity],
    };
    const out = paste(blockDoc, createBlankDocument('T', 'mm'));
    const inner = out.blocks.PLATE.entities[0] as DimensionEntity;
    expect(computeDimensionGeometry(inner, out).label).toBe('101.6  mm [4.000  in]');
  });

  it('same units: the copy is unchanged, bit for bit', () => {
    const src = drawingWithDim('in', 4, workshop('in'));
    const out = paste(src, createBlankDocument('T', 'in'));
    expect(out.dimStyles?.find((s) => s.name === 'Workshop')).toEqual(workshop('in'));
    expect(label(out)).toBe('4.000  in [101.600  mm]');
  });

  it('every pair of units: the real length never changes', () => {
    const units: CadUnit[] = ['mm', 'cm', 'm', 'in', 'ft'];
    for (const from of units) for (const to of units) {
      const style: DimStyle = { ...createBlankDocument('S', from).dimStyle, name: 'U', unitSuffix: ` ${from}`, altUnits: true, altScale: 1, altSuffix: ` ${from}` };
      const out = paste(drawingWithDim(from, 1000 / MM[from], style), createBlankDocument('T', to));
      expect(value(out) * MM[to], `${from}->${to}`).toBeCloseTo(1000, 6);
    }
  });
});
