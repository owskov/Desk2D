import { describe, expect, it } from 'vitest';
import {
  bindXrefGroup, copyNestedBlockEntity, computeDimensionGeometry, createBlankDocument, createXrefWithLinetypes, fitIncomingTableNames,
  applyUnitChange, makeBaseProps, matchUnitNotice, reloadXrefEntity, resolveDimStyle, scaleEntity, switchDocumentUnits,
  type CadDocument, type CadUnit, type DimensionEntity,
} from '@core/index';
import { collectCopyTables, addPastedTables } from '@core/pasteTables';
import { clipboardUnitsOf, planPasteUnits, scalePayloadForUnits } from '@core/pasteUnits';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { serializeDrawingDwg } from './drawingDwg';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToPdf } from './pdfExporter';
import { entryFromDrawing, prepareInsert } from './myBlocks';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';

const zero = { x: 0, y: 0 };
const reopen = (doc: CadDocument) => deserializeProject(serializeProject(doc));
const first = (doc: CadDocument) => doc.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
const label = (doc: CadDocument) => computeDimensionGeometry(first(doc), doc).label;
function printed(doc: CadDocument) {
  const bytes = exportDocumentToPdf(doc, {
    ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 1, viewports: [], paperEntities: [], showTitleBlock: false,
  });
  return [...new TextDecoder('latin1').decode(bytes).matchAll(/\(([^()]*)\)\s*Tj/g)].map((m) => m[1]);
}

function dimension(doc: CadDocument, width: number): DimensionEntity {
  return { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', p1: zero, p2: { x: width, y: 0 }, textPos: { x: width / 2, y: width / 4 } };
}

function inches() {
  const d = createBlankDocument('Part', 'in');
  d.dimStyle = { ...d.dimStyle, name: 'Detail', unitFormat: 4, precision: 3 };
  d.dimStyles = [d.dimStyle];
  d.entities = [{ ...dimension(d, 2), styleName: 'Detail' }];
  return d;
}

function paste(src: CadDocument, dst: CadDocument) {
  const units = clipboardUnitsOf(src.settings);
  const payload = { ...collectCopyTables(src, src.entities), entities: src.entities, units };
  const scaled = scalePayloadForUnits(payload, planPasteUnits(units, dst.settings).factor);
  const { incoming } = fitIncomingTableNames(dst, scaled);
  return { ...dst, ...addPastedTables(dst, incoming), entities: incoming.entities };
}

describe('dimension display between drawings', () => {
  it('uses the receiving format for an incoming style and a local format override, including DXF text', () => {
    const src = inches();
    const host = createBlankDocument('Plate', 'mm');
    for (const source of [src, parseDxf(writeDxf(src))]) {
      const result = reopen(paste(source, host));
      expect(label(result)).toBe('50.80');
      expect(printed(result)).toContain('50.80');
      expect(first(result).styleName).toBe('Detail');
      expect(resolveDimStyle(first(result), result).textHeight).toBeCloseTo(0.125 * 25.4);
    }
    first(src).styleOverrides = { unitFormat: 4, precision: 4, dimPost: '<> in' };
    expect(label(paste(src, host))).toBe('50.80 mm');
    expect(first(src).styleOverrides).toEqual({ unitFormat: 4, precision: 4, dimPost: '<> in' });
    expect(label(paste(src, createBlankDocument('Copy', 'in')))).toBe(label(src));
  });

  it('keeps the receiving style on a name collision and honours decimal or architectural inches', () => {
    const src = createBlankDocument('Plate', 'mm');
    src.entities = [{ ...dimension(src, 50.8), styleName: src.dimStyle.name }];
    const host = inches();
    expect(label(paste(src, host))).toBe('2"');
    host.dimStyles!.push({ ...host.dimStyle, name: src.dimStyle.name, unitFormat: 2, precision: 4 });
    expect(label(paste(src, host))).toBe('2.0000');
  });

  it('fits dimension overrides inside pasted and library blocks, attachments, reloads and bound references', () => {
    const src = inches();
    first(src).styleOverrides = { unitFormat: 4, textHeight: 0.125 };
    const host = createBlankDocument('Plate', 'mm');
    const { xref } = createXrefWithLinetypes(host, src, 'part.f2d', zero, 25.4);
    const attached = { ...host, entities: [xref] };
    const loaded = reloadXrefEntity(attached, xref.id, src);
    for (const doc of [attached, loaded, bindXrefGroup(loaded, xref.id)]) expect(printed(reopen(doc))).toContain('50.80');
    src.blocks.Part = { name: 'Part', entities: src.entities, basePoint: zero };
    const entry = entryFromDrawing(src, 'Part', 'part', '2020-01-01T00:00:00Z');
    const prepared = prepareInsert(host, entry, 'keep');
    const insert = { ...makeBaseProps(src), type: 'insert' as const, blockName: 'Part', position: zero, rotation: 0, scaleX: 1, scaleY: 1 };
    src.entities = [insert];
    expect(printed(paste(src, host))).toContain('50.80');
    expect(printed({ ...host, blocks: prepared.defs, entities: [{ ...insert, scaleX: 25.4, scaleY: 25.4 }] })).toContain('50.80');
  });
});

function plate() {
  const d = createBlankDocument('Plate', 'mm');
  d.dimStyle = { ...d.dimStyle, unitSuffix: ' mm', textHeight: 3.5, arrowSize: 2.5, toleranceMode: 'symmetrical',
    toleranceUpper: 0.1, toleranceLower: 0.1, roundOff: 0.5, lineIncrement: 8, tickExtend: 1, multilineWrapWidth: 42, annotative: true };
  d.dimStyles = [d.dimStyle];
  d.settings.annotativeScale = 2;
  d.entities = [{ ...dimension(d, 25.4), styleOverrides: { textHeight: 5, arrowSize: 3, extOffset: 1, extExtend: 2, toleranceUpper: 0.25 } }];
  return d;
}

it('warns about manual labels in the conversion message and requests one undo step', () => {
  const src = plate();
  const run = () => handleCommandInput(startCommand('UNITSWITCH', src, new Set()).nextState!, 'in', src, null, 1);
  first(src).textOverride = '<>';
  expect(run().logs?.join(' ')).not.toContain('Check');
  first(src).textOverride = '25.4 mm';
  const result = run();
  expect(result.logs).toHaveLength(1);
  expect(result.logs![0]).toContain('Check');
  expect(result.pushUndo).toBe(true);
  expect(first(result.docPatch!(src)).textOverride).toBe('25.4 mm');
});

it('retains the referenced style tolerance as well as a local override after attach, reload and bind', () => {
  const src = plate();
  const host = createBlankDocument('Part', 'in');
  const { xref } = createXrefWithLinetypes(host, src, 'plate.f2d', zero, 1 / 25.4);
  host.entities = [xref];
  const loaded = reloadXrefEntity(host, xref.id, src);
  for (const doc of [host, loaded, bindXrefGroup(loaded, xref.id)]) {
    expect(printed(reopen(doc)).join(' ')).toContain('+0.009843/-0.003937');
  }
});

const units: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
describe('changing units in Settings', () => {
  it('keeps coordinates on Match, preserves custom tolerances and ignores a notice after Undo', () => {
    const doc = plate();
    const changed = applyUnitChange(doc, { units: 'in' });
    expect(changed.needsStylePrompt).toBe(true);
    expect(matchUnitNotice(doc, 'mm', 'in')).toBe(doc);
    const matched = matchUnitNotice(changed.doc, 'mm', 'in');
    expect(first(matched).p2).toEqual(first(doc).p2);
    const style = resolveDimStyle(first(matched), matched);
    expect(style.toleranceUpper).toBeCloseTo(0.25 / 25.4, 9);
    expect(style.roundOff).toBeCloseTo(0.5 / 25.4, 9);
    expect(matched.dimStyle.toleranceUpper).toBeCloseTo(doc.dimStyle.toleranceUpper! / 25.4, 9);
    expect(matched.settings.units).toBe('in');
  });

  it.each([false, true])('converts measurements exactly once, including references (already scaled: %s)', (manual) => {
    const doc = createBlankDocument('Plate', 'mm');
    doc.dimStyle = { ...doc.dimStyle, decimalSeparator: ',', precision: 2 };
    doc.dimStyles = [doc.dimStyle, { ...doc.dimStyle, name: 'Detail' }];
    doc.entities = [
      { ...dimension(doc, 76.2), styleName: doc.dimStyle.name, styleOverrides: {
        toleranceMode: 'symmetrical', toleranceUpper: 0.254, toleranceLower: 0.254, tolerancePrecision: 3, textHeight: 3.3, arrowSize: 2,
      } },
      { ...dimension(doc, 50.8), styleName: 'Detail' },
      createXrefWithLinetypes(doc, inches(), 'Part.f2d', zero, 25.4).xref,
    ];
    const change = (d: CadDocument, unit: CadUnit) => {
      const factor = units[d.settings.units] / units[unit];
      const input = manual ? { ...d, entities: d.entities.map(e => scaleEntity(e, zero, factor)) } : d;
      if (manual) expect(first(input).styleOverrides!.toleranceUpper).toBe(first(d).styleOverrides!.toleranceUpper);
      return applyUnitChange(input, { ...d.settings, units: unit }, manual ? { adaptSizes: true } : { convertDrawing: true }).doc;
    };
    const moved = reopen(change(doc, 'in'));
    expect(label(moved)).toBe('3,0000 ±0,01000');
    expect(resolveDimStyle(first(moved), moved).arrowSize).toBeCloseTo(2 / 25.4);
    expect(resolveDimStyle(first(moved), moved).textHeight).toBeCloseTo(3.3 / 25.4);
    expect(printed(moved).filter(t => t === '2,0000')).toHaveLength(2);
    const back = change(moved, 'mm');
    expect(label(back)).toBe('76,20 ±0,254');
    expect(printed(back).filter(t => t === '50,80')).toHaveLength(2);
    expect(label(doc)).toBe('76,20 ±0,254');
  });
});

describe.each(Object.keys(units) as CadUnit[])('switch mm to %s', (unit) => {
  it('converts real distances once, retaining ratios and the original drawing', () => {
    const src = plate();
    const before = structuredClone(src);
    const moved = reopen(switchDocumentUnits(src, unit).doc);
    const display = resolveDimStyle(first(moved), moved);
    const original = resolveDimStyle(first(src), src);
    for (const key of ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'roundOff', 'toleranceUpper', 'toleranceLower',
      'lineIncrement', 'tickExtend', 'multilineWrapWidth'] as const) {
      expect(display[key]! * units[unit], key).toBeCloseTo(original[key]!, 10);
    }
    expect(moved.settings.annotativeScale).toBe(2);
    expect(display.unitSuffix.trim()).toBe(unit);
    expect(printed(moved).join(' ')).toContain(unit);
    const back = switchDocumentUnits(moved, 'mm').doc;
    expect(label(back).replace(/ +/g, ' ')).toBe(label(src).replace(/ +/g, ' '));
    expect(src).toEqual(before);
  });
});

it('returns to architectural inches after a metric edit and keeps literal dimension text', () => {
  const src = inches();
  src.entities.push({ ...dimension(src, 2), textOverride: '2 in REF' });
  const metric = reopen(switchDocumentUnits(src, 'mm').doc);
  expect(Number(label(metric))).toBeCloseTo(50.8);
  expect((metric.entities[1] as DimensionEntity).textOverride).toBe('2 in REF');
  const back = switchDocumentUnits(metric, 'in').doc;
  expect(label(back)).toBe(label(src));
});

it('keeps angular tolerances in degrees when a linear dimension shares the style', () => {
  const src = plate();
  const angle: DimensionEntity = { ...dimension(src, 25.4), dimType: 'angular', p3: { x: 0, y: 25.4 },
    styleOverrides: { textHeight: 5, toleranceUpper: 0.25 } };
  src.entities.unshift(angle);
  const moved = switchDocumentUnits(src, 'in').doc;
  expect(label(moved)).toBe(label(src));
  expect(resolveDimStyle(first(moved), moved).textHeight).toBeCloseTo(5 / 25.4);
});

it('converts an individual rounding increment and template without changing literal text or alternate lengths', () => {
  const src = plate();
  first(src).styleOverrides = { dimPost: 'REF <> mm', roundOff: 0.1, altUnits: true, altScale: 1 / 25.4,
    altPost: '[] in', altPrecision: 3, toleranceMode: 'none' };
  const moved = switchDocumentUnits(src, 'cm').doc;
  expect(label(moved)).toBe('REF 2.540 cm [1.000 in]');
  expect(first(moved).styleOverrides!.roundOff).toBeCloseTo(0.01);
  expect(label(switchDocumentUnits(moved, 'mm').doc)).toBe(label(src));
});

it('preserves converted values, tolerances and overrides in exchange files', async () => {
  const src = plate();
  const moved = switchDocumentUnits(src, 'in').doc;
  const expected = label(moved);
  expect(expected).not.toContain('mm');
  for (const doc of [reopen(moved), parseDxf(writeDxf(moved)), (await parseDwg(writeDwgR2000(moved), 'plate.dwg')).doc]) {
    const ds = resolveDimStyle(first(doc), doc);
    expect(ds.textHeight).toBeCloseTo(5 / 25.4, 8);
    expect(ds.toleranceUpper).toBeCloseTo(0.25 / 25.4, 8);
    expect(ds.toleranceLower).toBeCloseTo(0.1 / 25.4, 8);
    expect(label(doc)).toBe(expected);
    // DXF can flatten automatic wrapping into a single PDF text run.
    expect(printed(doc).join(' ')).toBe(expected);
  }
});

it('scales leaders, tables and the viewport camera without moving paper or changing annotation ratios', () => {
  const src = plate();
  src.entities.push(
    { ...makeBaseProps(src), type: 'leader', points: [zero, { x: 25.4, y: 0 }], text: 'A', arrowSize: 2.54, textHeight: 5.08 },
    { ...makeBaseProps(src), type: 'table', position: zero, rows: 1, cols: 1, cells: [['A']], colWidths: [25.4], rowHeights: [12.7], textHeight: 2.54 },
  );
  src.layouts[0].viewports = [{ id: 'v', x: 10, y: 20, width: 80, height: 60, camera: { x: 25.4, y: 0, zoom: 1 }, scale: 2, locked: true, frozenLayers: [] }];
  const moved = reopen(switchDocumentUnits(src, 'in').doc);
  expect(moved.entities[1]).toMatchObject({ arrowSize: expect.closeTo(0.1), textHeight: expect.closeTo(0.2) });
  expect(moved.entities[2]).toMatchObject({ colWidths: [expect.closeTo(1)], rowHeights: [expect.closeTo(0.5)], textHeight: expect.closeTo(0.1) });
  expect(moved.layouts[0].viewports![0]).toMatchObject({ x: 10, y: 20, scale: 2, camera: { x: expect.closeTo(1), zoom: expect.closeTo(25.4) } });
  expect(moved.settings.annotativeScale).toBe(2);
});

// A 4 in reference edge and a right angle share a style. Only the linear tolerance changes units.
function sample(unit: 'mm' | 'in') {
  const d = createBlankDocument('Part', unit);
  const mm = unit === 'in' ? 25.4 : 1;
  const length = 101.6 / mm;
  const style = {
    ...d.dimStyle, name: 'Detail', precision: 3, unitSuffix: unit, altUnits: true,
    altScale: unit === 'in' ? 25.4 : 1 / 25.4, altPrecision: 4, altSuffix: unit === 'in' ? 'mm' : 'in',
    toleranceMode: 'symmetrical' as const, toleranceUpper: 0.254 / mm,
  };
  d.dimStyles = [d.dimStyle, style];
  d.entities = [
    { ...makeBaseProps(d), type: 'line', p1: zero, p2: { x: length, y: 0 } },
    { ...dimension(d, length), styleName: style.name, textPos: { x: length / 2, y: -length / 4 } },
    { ...dimension(d, length), styleName: style.name, dimType: 'angular', p3: { x: 0, y: length },
      styleOverrides: { toleranceUpper: 0.25, angularPrecision: 2 } },
  ];
  return d;
}

async function verifyDimensions(doc: CadDocument, expected: string) {
  const f2d = serializeProject(doc);
  const dxf = writeDxf(doc, { xrefsAsBlocks: true });
  const dwg = serializeDrawingDwg(doc).bytes;
  const angle = '90.00° ±0.25°';
  const mm = { in: 25.4, mm: 1, cm: 10, m: 1000, ft: 304.8 }[doc.settings.units];
  for (const [type, opened] of [
    ['F2D', deserializeProject(f2d)], ['DXF', parseDxf(dxf)], ['DWG', (await parseDwg(dwg, 'part.dwg')).doc],
  ] as const) {
    const ref = opened.entities[0];
    const entities = ref.type === 'xref' ? ref.entities.map(e => copyNestedBlockEntity(ref, e.id, opened)) : opened.entities;
    const edge = entities.find(e => e?.type === 'line');
    const dims = entities.filter((e): e is DimensionEntity => e?.type === 'dimension');
    const linear = dims.find(e => e.dimType !== 'angular')!;
    const angular = dims.find(e => e.dimType === 'angular')!;
    const value = computeDimensionGeometry(linear, opened);
    const degrees = computeDimensionGeometry(angular, opened);
    expect(opened.settings.units, type).toBe(doc.settings.units);
    // DXF rounds the Xref's reciprocal inch scale to nine decimal places.
    const digits = type === 'DXF' && ref.type === 'xref' ? 5 : 7;
    expect(edge?.type === 'line' && (edge.p2.x - edge.p1.x) * mm, type).toBeCloseTo(101.6, digits);
    expect(value.value * mm, type).toBeCloseTo(101.6, digits);
    expect(resolveDimStyle(linear, opened).toleranceUpper! * mm, type).toBeCloseTo(0.254, 7);
    expect(value.label, type).toBe(expected);
    expect(degrees.value, type).toBeCloseTo(90, 7);
    expect(degrees.label, type).toBe(angle);
  }
  const text = printed(doc).join(' ').replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  expect(text).toContain(expected);
  expect(text).toContain(angle);
}

it.each([
  ['mm', 'in', '4.0000 in ±0.0100 [101.600 mm]'],
  ['in', 'mm', '101.6000 mm ±0.2540 [4.000 in]'],
  ['in', 'cm', '10.16 cm ±0.0254 [101.6000 mm]'],
  ['in', 'm', '0.10 m ±0.000254 [101.6000 mm]'],
] as const)('saves pasted and reloaded dimensions from %s to %s', async (from, to, expected) => {
  const src = sample(from);
  const host = createBlankDocument('Host', to);
  await verifyDimensions(paste(src, host), expected);
  const factor = planPasteUnits(clipboardUnitsOf(src.settings), host.settings).factor;
  const { xref } = createXrefWithLinetypes(host, createBlankDocument('Empty', from), 'part.f2d', zero, factor);
  host.entities = [xref];
  // Xref snapshots carry the suffix as DIMPOST, after the tolerance.
  const xrefText = expected.replace(/ ([a-z]+) (±[\d.]+)/, ' $2 $1');
  await verifyDimensions(reloadXrefEntity(host, xref.id, src), xrefText);
});

it('saves the same lengths and degrees on both legs of a unit switch', async () => {
  const src = sample('mm');
  const style = src.dimStyles!.at(-1)!;
  style.altScale = 0.1;
  style.altSuffix = 'cm';
  const switched = switchDocumentUnits(src, 'in').doc;
  await verifyDimensions(switched, '4.00000 in ±0.01000 [10.1600 cm]');
  await verifyDimensions(switchDocumentUnits(reopen(switched), 'mm').doc, '101.600 mm ±0.254 [10.1600 cm]');
});
