import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry, createBlankDocument, createDefaultDimStyle, makeBaseProps,
  type CadDocument, type CadEntity, type DimStyle, type DimensionEntity,
} from '@core/index';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { parseDwg } from './reader';
import { writeDwgR2000WithReport } from './r2000Writer';

/**
 * The dimension style Standard keeps its own values in a DWG, also when another style is active (#176). Before the
 * fix Standard was written with the active style's values, so a 100 mm dimension in Standard (factor 1, 0 decimals)
 * read 200.0 after reopening when STD2 (factor 2, 1 decimal) was active.
 */
const STANDARD: DimStyle = {
  ...createDefaultDimStyle('mm'), name: 'Standard', linearFactor: 1, precision: 0, textHeight: 2.5, arrowSize: 2.5,
  tickStyle: 'arrow', unitFormat: 2,
};
const STD2: DimStyle = {
  ...createDefaultDimStyle('mm'), name: 'STD2', linearFactor: 2, precision: 1, textHeight: 5, arrowSize: 4,
  tickStyle: 'archtick', unitFormat: 4,
};

function drawing(styles: DimStyle[], active: DimStyle): CadDocument {
  const doc = createBlankDocument('Styles');
  const D = { ...makeBaseProps(doc), layer: 'DIMENSIONS', type: 'dimension', dimType: 'linear', linearDir: 'horizontal' } as const;
  doc.dimStyles = styles.map((s) => ({ ...s }));
  doc.dimStyle = { ...active };
  doc.entities = [
    { ...D, id: 'std', styleName: 'Standard', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
    { ...D, id: 'two', styleName: 'STD2', p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 }, textPos: { x: 50, y: 35 } },
    { ...D, id: 'none', p1: { x: 0, y: 100 }, p2: { x: 100, y: 100 }, textPos: { x: 50, y: 85 } },
  ] as CadEntity[];
  return doc;
}

const dwgRoundTrip = async (doc: CadDocument) => (await parseDwg(writeDwgR2000WithReport(doc).bytes, 'Styles.dwg')).doc;
const twice = async (doc: CadDocument) => dwgRoundTrip(await dwgRoundTrip(doc));
const styleOf = (doc: CadDocument, name: string) => {
  const key = name.toUpperCase();
  if ((doc.dimStyle.name || '').toUpperCase() === key) return doc.dimStyle;
  return (doc.dimStyles ?? []).find((s) => s.name.toUpperCase() === key);
};
const fields = (s?: DimStyle) => s && ({
  factor: s.linearFactor ?? 1, decimals: s.precision, textHeight: s.textHeight, arrowSize: s.arrowSize, arrows: s.tickStyle,
  unitFormat: s.unitFormat ?? 2,
});
// Ids change on reopen, so each dimension is known by its height: std at y 0, two at y 50, none at y 100.
const ROW: Record<number, string> = { 0: 'std', 50: 'two', 100: 'none' };
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const labels = (doc: CadDocument) => Object.fromEntries(dims(doc)
  .map((e) => [ROW[Math.round(e.p1.y)], computeDimensionGeometry(e, doc).label]));
const byStyle = (doc: CadDocument) => Object.fromEntries(dims(doc)
  .map((e) => [ROW[Math.round(e.p1.y)], (e.styleName ?? doc.dimStyle.name).toUpperCase()]));

describe('DWG R2000 dimension style Standard (#176)', () => {
  it('keeps Standard and the active STD2 with their own values through two DWG round trips', async () => {
    const doc = drawing([STANDARD, STD2], STD2);
    const back = await twice(doc);
    expect(fields(styleOf(back, 'Standard'))).toEqual(fields(STANDARD));
    expect(fields(styleOf(back, 'STD2'))).toEqual(fields(STD2));
    expect(back.dimStyle.name).toBe('STD2');
    expect(labels(back).std).toBe('100');
    expect(labels(back)).toEqual(labels(doc));
    // A dimension without a style name still follows the active style.
    expect(labels(back).none).toBe(labels(back).two);
    expect(byStyle(back).none).toBe('STD2');
  });

  it('keeps Standard when it is written in another case', async () => {
    const doc = drawing([{ ...STANDARD, name: 'STANDARD' }, STD2], STD2);
    const back = await twice(doc);
    expect(fields(styleOf(back, 'Standard'))).toEqual(fields(STANDARD));
    expect(fields(styleOf(back, 'STD2'))).toEqual(fields(STD2));
    expect(labels(back).std).toBe('100');
    expect(back.dimStyle.name).toBe('STD2');
  });

  it('writes the neutral defaults, never the active style, for Standard when the drawing has none', async () => {
    const doc = drawing([STD2], STD2);
    const back = await twice(doc);
    expect(fields(styleOf(back, 'Standard'))).toEqual(fields({ ...createDefaultDimStyle('mm'), name: 'Standard' }));
    expect(fields(styleOf(back, 'STD2'))).toEqual(fields(STD2));
    expect(back.dimStyle.name).toBe('STD2');
  });

  it('writes the inch defaults for a missing Standard in an inch drawing', async () => {
    const inch: DimStyle = { ...createDefaultDimStyle('in'), name: 'STD2', linearFactor: 2, precision: 1, unitFormat: 4 };
    const doc = drawing([inch], inch);
    doc.settings = { ...doc.settings, units: 'in' };
    const back = await twice(doc);
    expect(fields(styleOf(back, 'Standard'))).toEqual(fields({ ...createDefaultDimStyle('in'), name: 'Standard' }));
    expect(fields(styleOf(back, 'STD2'))).toEqual(fields(inch));
    expect(back.dimStyle.name).toBe('STD2');
  });

  it('uses the active values when Standard itself is active', async () => {
    const newer = { ...STANDARD, precision: 2, textHeight: 3.5 };
    const doc = drawing([STANDARD, STD2], newer);
    const back = await twice(doc);
    expect(fields(styleOf(back, 'Standard'))).toEqual(fields(newer));
    expect(fields(styleOf(back, 'STD2'))).toEqual(fields(STD2));
    expect(back.dimStyle.name.toUpperCase()).toBe('STANDARD');
    expect(labels(back).std).toBe('100.00');
    expect(labels(back).none).toBe('100.00');
  });

  it('keeps the Standard dimension text when the reopened DWG is saved as DXF', async () => {
    const back = await dwgRoundTrip(drawing([STANDARD, STD2], STD2));
    const dxf = writeDxf(back);
    const again = parseDxf(dxf, 'Styles.dxf');
    expect(fields(styleOf(again, 'Standard'))).toEqual(fields(STANDARD));
    expect(labels(again).std).toBe('100');
    // The *D geometry block of the Standard dimension holds its text: 100, never 200.0 from STD2.
    const blocks = dxf.split(/\r?\n/).map((l) => l.trim());
    const texts: string[] = [];
    for (let i = 0; i + 1 < blocks.length; i += 2) if (blocks[i] === '1') texts.push(blocks[i + 1]);
    const plain = texts.map((t) => t.replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, ''));
    expect(plain.filter((t) => t === '100')).toHaveLength(1);
  });
});
