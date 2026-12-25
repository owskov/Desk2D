import { describe, expect, it } from 'vitest';
import {
  buildEditedDimStyle, computeDimensionGeometry, createBlankDocument, dimStyleFormValues, formatEntityListReport,
  makeBaseProps, withoutOwnDecimalMark,
  type CadDocument, type DimensionEntity, type DimStyle,
} from '@core/index';

/**
 * DIMDSEP (dimension decimal separator). Facit measured in AutoCAD LT 2027: with DIMDSEP="," AutoCAD writes the
 * decimal comma in the value, tolerances, limits, alternate units, decimal angles, ordinate, radius and diameter
 * dimensions and in `<>` text, but not in Engineering or Scientific units and never in hand-written text. Only the
 * way the number is written changes: the measured value and every digit stay the same.
 */
type DimInput = Partial<DimensionEntity> & Pick<DimensionEntity, 'dimType' | 'p1' | 'p2' | 'textPos'>;

function docWith(style: Partial<DimStyle> = {}, units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument('Dsep', units);
  doc.dimStyle = { ...doc.dimStyle, precision: 2, zeroSuppression: 0, unitSuffix: '', ...style };
  doc.dimStyles = [doc.dimStyle];
  return doc;
}
function dim(doc: CadDocument, d: DimInput): DimensionEntity {
  const e = { ...makeBaseProps(doc), id: d.id ?? `d${doc.entities.length}`, type: 'dimension', ...d } as DimensionEntity;
  doc.entities.push(e);
  return e;
}
const lin = (len: number, extra: Partial<DimInput> = {}): DimInput =>
  ({ dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: len, y: 0 }, textPos: { x: len / 2, y: 5 }, ...extra });
function label(style: Partial<DimStyle>, d: DimInput, units: 'mm' | 'in' = 'mm'): { label: string; value: number } {
  const doc = docWith(style, units);
  const g = computeDimensionGeometry(dim(doc, d), doc);
  return { label: g.label, value: g.value };
}

const CASES: Array<[string, Partial<DimStyle>, DimInput, string, string, ('mm' | 'in')?]> = [
  ['A decimal', {}, lin(12.5), '12,50', '12.50'],
  ['B symmetrical tolerance', { toleranceMode: 'symmetrical', toleranceUpper: 0.05 }, lin(13.25), '13,25 ±0,05', '13.25 ±0.05'],
  ['C deviation tolerance', { toleranceMode: 'deviation', toleranceUpper: 0.1, toleranceLower: 0.05 }, lin(14.125), '14,13 +0,10/-0,05', '14.13 +0.10/-0.05'],
  ['D limits', { toleranceMode: 'limits', toleranceUpper: 0.1, toleranceLower: 0.05 }, lin(15.5), '15,60/15,45', '15.60/15.45'],
  ['E alternate units', { altUnits: true, altScale: 1 / 25.4, altSuffix: 'in' }, lin(16.75), '16,75 [0,66 in]', '16.75 [0.66 in]'],
  ['F decimal angle', {}, { dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 },
    p3: { x: 20 * Math.cos((45.5 * Math.PI) / 180), y: 20 * Math.sin((45.5 * Math.PI) / 180) }, textPos: { x: 15, y: 6 } }, '45,50°', '45.50°'],
  ['G ordinate', {}, { dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 17.5, y: 30 }, p2: { x: 17.5, y: 40 }, textPos: { x: 17.5, y: 40 } }, 'X=17,50', 'X=17.50'],
  ['H <> text', {}, lin(18.5, { textOverride: '<> TYP' }), '18,50 TYP', '18.50 TYP'],
  ['I hand-written text', {}, lin(19.5, { textOverride: '12.5 MAX' }), '12.5 MAX', '12.5 MAX'],
  ['J radius', {}, { dimType: 'radius', p1: { x: 0, y: 0 }, p2: { x: 7.5, y: 0 }, textPos: { x: 12, y: 4 } }, 'R7,50', 'R7.50'],
  ['J2 diameter', {}, { dimType: 'diameter', p1: { x: 0, y: 0 }, p2: { x: 7.5, y: 0 }, textPos: { x: 12, y: 4 } }, 'Ø15,00', 'Ø15.00'],
  ['K engineering', { unitFormat: 3 }, lin(12.5), `1'-0.50"`, `1'-0.50"`, 'in'],
  ['K2 engineering below a foot', { unitFormat: 3 }, lin(0.5), `0.50"`, `0.50"`, 'in'],
  // Desk2D writes 1'-1/2" where AutoCAD writes 1'-0 1/2" (older difference, not about the separator).
  ['L architectural', { unitFormat: 4, precision: 3 }, lin(12.5), `1'-1/2"`, `1'-1/2"`, 'in'],
  ['M fractional', { unitFormat: 5, precision: 3 }, lin(12.5), '12 1/2', '12 1/2', 'in'],
  ['N scientific', { unitFormat: 1 }, lin(1250.75), '1.25E+03', '1.25E+03'],
  // AutoCAD's Windows Desktop follows the Windows number format; the drawing's DIMDSEP is Desk2D's closest match.
  ['N2 Windows Desktop', { unitFormat: 6 }, lin(12.5), '12,50', '12.50'],
  ['O trailing zeros suppressed', { zeroSuppression: 8 }, lin(20.5), '20,5', '20.5'],
  ['P leading zero suppressed', { zeroSuppression: 4 }, lin(0.5), ',50', '.50'],
  ['Q suffix', { unitSuffix: 'mm' }, lin(21.5), '21,50 mm', '21.50 mm'],
  ['Q2 suffix with its own full stop', { unitSuffix: 'in.' }, lin(21.5), '21,50 in.', '21.50 in.'],
  ['R DIMLFAC and DIMRND', { linearFactor: 2, roundOff: 0.25 }, lin(5.18), '10,25', '10.25'],
  ['S aligned', {}, { dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 9, y: 12 }, textPos: { x: 0, y: 15 } }, '15,00', '15.00'],
  ['T no thousands separator', {}, lin(1250.75), '1250,75', '1250.75'],
  ['U measured to the left', {}, { dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: -12.5, y: 0 }, textPos: { x: -6, y: 5 } }, '12,50', '12.50'],
  ['W tolerance finer than the precision', { toleranceMode: 'symmetrical', toleranceUpper: 0.0005 }, lin(10), '10,00 ±0,0005', '10.00 ±0.0005'],
  ['X arc length', {}, { dimType: 'arcLength', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, p3: { x: 0, y: 10 }, textPos: { x: 9, y: 9 } }, '⌒15,71', '⌒15.71'],
];

describe('DIMDSEP: dimension text keeps the drawing\'s decimal separator (facit from AutoCAD LT 2027)', () => {
  for (const [name, style, d, comma, period, units] of CASES) {
    it(`${name}: "${comma}" with a comma, "${period}" with a period, same value`, () => {
      const c = label({ ...style, decimalSeparator: ',' }, d, units);
      const p = label({ ...style, decimalSeparator: '.' }, d, units);
      const none = label(style, d, units);
      expect(c.label).toBe(comma);
      expect(p.label).toBe(period);
      expect(none.label).toBe(period);
      expect(c.value).toBe(p.value);
    });
  }

  it('V: a dimension\'s own separator wins over its style, both ways (AutoCAD DIMOVERRIDE)', () => {
    expect(label({ decimalSeparator: ',' }, lin(22.5, { styleOverrides: { decimalSeparator: '.' } })).label).toBe('22.50');
    expect(label({ decimalSeparator: '.' }, lin(22.5, { styleOverrides: { decimalSeparator: ',' } })).label).toBe('22,50');
  });

  it('applying a style drops only the dimension\'s own decimal mark', () => {
    expect(withoutOwnDecimalMark({ decimalSeparator: ',' })).toBeUndefined();
    expect(withoutOwnDecimalMark({ decimalSeparator: ',', textHeight: 3.5 })).toEqual({ textHeight: 3.5 });
    const keep = { textHeight: 3.5 };
    expect(withoutOwnDecimalMark(keep)).toBe(keep);
    expect(withoutOwnDecimalMark(undefined)).toBeUndefined();
  });

  it('a named style carries its own separator; the current style does not leak into it', () => {
    const doc = docWith({ decimalSeparator: '.' });
    doc.dimStyles!.push({ ...doc.dimStyle, name: 'ISO-KOMMA', decimalSeparator: ',' });
    const a = dim(doc, lin(12.5, { styleName: 'ISO-KOMMA' }));
    const b = dim(doc, lin(12.5));
    expect(computeDimensionGeometry(a, doc).label).toBe('12,50');
    expect(computeDimensionGeometry(b, doc).label).toBe('12.50');
  });

  it('LIST shows the dimension text as drawn; the measured number stays a number', () => {
    const doc = docWith({ decimalSeparator: ',' });
    const e = dim(doc, lin(12.5));
    const report = formatEntityListReport(e, doc).join('\n');
    expect(report).toContain('Text="12,50"');
    expect(report).toMatch(/Measured=12\.5/);
  });

  it('editing a dim style keeps the chosen decimal mark, and changing another field keeps the one it had', () => {
    const doc = docWith();
    const iso = doc.dimStyle;
    const comma = buildEditedDimStyle(doc, iso, iso.name, { ...dimStyleFormValues(iso), decimalSeparator: ',' });
    expect(comma.decimalSeparator).toBe(',');
    doc.dimStyle = comma;
    doc.dimStyles = [comma];
    const taller = buildEditedDimStyle(doc, comma, comma.name, { ...dimStyleFormValues(comma), textHeight: 5 });
    expect(taller).toMatchObject({ textHeight: 5, decimalSeparator: ',' });
    // A form that does not show the mark (values without it) leaves the style's own mark alone.
    const { decimalSeparator: _hidden, ...withoutMark } = dimStyleFormValues(comma);
    expect(buildEditedDimStyle(doc, comma, comma.name, { ...withoutMark, precision: 3 }).decimalSeparator).toBe(',');
    // Back to a period: '.' is the default, so the style keeps no value of its own, as a file without DIMDSEP.
    const period = buildEditedDimStyle(doc, comma, 'MECH', { ...dimStyleFormValues(comma), decimalSeparator: '.' });
    expect(period.name).toBe('MECH');
    expect('decimalSeparator' in period).toBe(false);
    expect(computeDimensionGeometry(dim(doc, lin(12.5, { styleName: 'MECH' })), { ...doc, dimStyles: [comma, period] }).label).toBe('12.50');
  });
});
