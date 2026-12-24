import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, type CadDocument, type CadEntity, type DimensionEntity } from '@core/index';
import { applyFileDimensionAssociations, type FileDimAssoc } from '@core/dimensionAssociation';
import { syncAssociativeDimensions } from '@parametric/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';

/**
 * maal-kobling-dxf-dwg-01, Krav 3 and 4: dimension links in files from other CAD programs (DIMASSOC objects written
 * the way the AutoCAD LT console writes them: AcDbOsnapPointRef with osnap, main object, gs marker, parameter and an
 * unset cached point), and dimensions without a link. The drawings are synthetic and written out here as DXF text.
 */

type Pairs = Array<[number, string | number]>;

const dxf = (entities: Pairs[], objects: Pairs[]): string => {
  const out: string[] = [];
  const put = (pairs: Pairs) => { for (const [c, v] of pairs) out.push(String(c), String(v)); };
  put([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$DIMASSOC'], [280, 2], [0, 'ENDSEC']]);
  put([[0, 'SECTION'], [2, 'ENTITIES']]);
  for (const e of entities) put(e);
  put([[0, 'ENDSEC'], [0, 'SECTION'], [2, 'OBJECTS']]);
  for (const o of objects) put(o);
  put([[0, 'ENDSEC'], [0, 'EOF']]);
  return out.join('\n') + '\n';
};

const entity = (type: string, handle: string, reactors: string[], body: Pairs): Pairs => [
  [0, type], [5, handle],
  ...(reactors.length ? ([[102, '{ACAD_REACTORS'], ...reactors.map((r): [number, string] => [330, r]), [102, '}']] as Pairs) : []),
  [330, '1F'], [100, 'AcDbEntity'], [8, '0'], ...body,
];
const lineAt = (handle: string, reactors: string[], x1: number, y1: number, x2: number, y2: number) =>
  entity('LINE', handle, reactors, [[100, 'AcDbLine'], [10, x1], [20, y1], [30, 0], [11, x2], [21, y2], [31, 0]]);
const circleAt = (handle: string, reactors: string[], x: number, y: number, r: number) =>
  entity('CIRCLE', handle, reactors, [[100, 'AcDbCircle'], [10, x], [20, y], [30, 0], [40, r]]);

/** A rotated linear dimension measuring (x1,y1)–(x2,y2) horizontally, its line at y = `at`. */
const linearDim = (handle: string, xdict: string | null, assoc: string | null, x1: number, y1: number, x2: number, y2: number, at: number, extra: Pairs = []): Pairs => [
  [0, 'DIMENSION'], [5, handle],
  ...(xdict ? ([[102, '{ACAD_XDICTIONARY'], [360, xdict], [102, '}']] as Pairs) : []),
  ...(assoc ? ([[102, '{ACAD_REACTORS'], [330, assoc], [102, '}']] as Pairs) : []),
  [330, '1F'], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbDimension'],
  [10, x2], [20, at], [30, 0], [11, (x1 + x2) / 2], [21, at + 1.9], [31, 0], [70, 32], [71, 5], [42, Math.abs(x2 - x1)],
  ...extra, [3, 'Standard'],
  [100, 'AcDbAlignedDimension'], [13, x1], [23, y1], [33, 0], [14, x2], [24, y2], [34, 0], [100, 'AcDbRotatedDimension'],
];

/** A radius dimension on a circle at (cx,cy) radius r, its rim point straight to the right. */
const radiusDim = (handle: string, xdict: string, assoc: string, cx: number, cy: number, r: number): Pairs => [
  [0, 'DIMENSION'], [5, handle], [102, '{ACAD_XDICTIONARY'], [360, xdict], [102, '}'], [102, '{ACAD_REACTORS'], [330, assoc], [102, '}'],
  [330, '1F'], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbDimension'],
  [10, cx], [20, cy], [30, 0], [11, cx + r + 10], [21, cy], [31, 0], [70, 36], [71, 5], [42, r], [3, 'Standard'],
  [100, 'AcDbRadialDimension'], [15, cx + r], [25, cy], [35, 0], [40, 0],
];

const xdictFor = (handle: string, dim: string, assoc: string): Pairs => [
  [0, 'DICTIONARY'], [5, handle], [330, dim], [100, 'AcDbDictionary'], [280, 1], [281, 1], [3, 'ACAD_DIMASSOC'], [360, assoc],
];
interface RefIn { osnap: number; geometry: string; param?: number; gs?: number; extra?: Pairs }
const ref = (r: RefIn): Pairs => [
  [1, 'AcDbOsnapPointRef'], [72, r.osnap], [331, r.geometry], ...(r.extra ?? []), [73, 2], [91, r.gs ?? 0], [40, r.param ?? 0],
  // AutoCAD leaves the cached point unset (z 2E+50): Desk2D reads the point from the object itself.
  [10, 0], [20, 0], [30, '2.000000000000000E+50'], [75, 0],
];
const dimAssoc = (handle: string, owner: string, dim: string, bits: number, refs: RefIn[], transSpace = 0): Pairs => [
  [0, 'DIMASSOC'], [5, handle], [102, '{ACAD_REACTORS'], [330, owner], [102, '}'], [330, owner], [100, 'AcDbDimAssoc'],
  [330, dim], [90, bits], [70, transSpace], [71, 0], ...refs.flatMap(ref),
];

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const valueOf = (doc: CadDocument, d: DimensionEntity) => Number(computeDimensionGeometry(d, doc).value.toFixed(4));
const linked = (d: DimensionEntity) => Boolean(d.assocRef1 || d.assocRef2 || d.assocRef3);
const editAll = (doc: CadDocument, change: (e: CadEntity) => CadEntity) =>
  syncAssociativeDimensions({ ...doc, entities: doc.entities.map((e) => (e.type === 'dimension' ? e : change(e))) });

/** Line 2D7 (0,0)–(40,0) with a linear dimension 2DD linked to both its ends, like the console's DIMLINEAR. */
const linkedLinear = (refs: RefIn[] = [{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1 }], bits = 3, transSpace = 0) => dxf(
  [lineAt('2D7', ['2F6'], 0, 0, 40, 0), linearDim('2DD', '2EC', '2F6', 0, 0, 40, 0, -10)],
  [xdictFor('2EC', '2DD', '2F6'), dimAssoc('2F6', '2EC', '2DD', bits, refs, transSpace)],
);

describe('dimension links in files from other CAD programs (DXF)', () => {
  it('a linear dimension on a line follows the line', () => {
    const doc = parseDxf(linkedLinear());
    const [d] = dims(doc);
    expect(d.assocRef1).toMatchObject({ pointRole: 'p1' });
    expect(d.assocRef2).toMatchObject({ pointRole: 'p2' });
    const after = editAll(doc, (e) => (e.type === 'line' ? { ...e, p2: { x: 60, y: 0 } } : e));
    expect(valueOf(after, dims(after)[0])).toBeCloseTo(60, 3);
  });

  it('a radius dimension on a circle follows the radius (R20 → R30)', () => {
    const doc = parseDxf(dxf(
      [circleAt('2D8', ['321'], 100, 0, 20), radiusDim('310', '31A', '321', 100, 0, 20)],
      [xdictFor('31A', '310', '321'), dimAssoc('321', '31A', '310', 2, [{ osnap: 3, geometry: '2D8' }])],
    ));
    const [d] = dims(doc);
    expect(linked(d)).toBe(true);
    const after = editAll(doc, (e) => (e.type === 'circle' ? { ...e, radius: 30 } : e));
    expect(valueOf(after, dims(after)[0])).toBeCloseTo(30, 3);
  });

  const fixedCases: Array<[string, string]> = [
    ['the link points to an object that is not in the file', linkedLinear([{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: 'ABC', param: 1 }])],
    ['a point names an intersection with a second object', linkedLinear([{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1, extra: [[332, '2D7']] }])],
    ['a point names two main objects', linkedLinear([{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1, extra: [[331, '2D7']] }])],
    ['the linked points are not where the dimension measures', linkedLinear([{ osnap: 1, geometry: '2D7', param: 1 }, { osnap: 13, geometry: '2D7' }])],
    ['the associativity bits do not match the refs', linkedLinear([{ osnap: 13, geometry: '2D7' }], 3)],
    ['a two-line angular style link (bits 15) on a linear dimension', linkedLinear([
      { osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1 }, { osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1 },
    ], 15)],
    ['the dimension is on a sheet and its geometry in model space', linkedLinear(undefined, 3, 1)],
    ['the dimension has two links', dxf(
      [lineAt('2D7', ['2F6', '2F9'], 0, 0, 40, 0), linearDim('2DD', '2EC', '2F6', 0, 0, 40, 0, -10)],
      [xdictFor('2EC', '2DD', '2F6'),
        dimAssoc('2F6', '2EC', '2DD', 3, [{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1 }]),
        dimAssoc('2F9', '2EC', '2DD', 3, [{ osnap: 13, geometry: '2D7' }, { osnap: 1, geometry: '2D7', param: 1 }])],
    )],
    ['the link points to another dimension', dxf(
      [lineAt('2D7', [], 0, 0, 40, 0), linearDim('2DD', '2EC', '2F6', 0, 0, 40, 0, -10), linearDim('2DE', null, null, 0, 0, 40, 0, -20)],
      [xdictFor('2EC', '2DD', '2F6'), dimAssoc('2F6', '2EC', '2DD', 3, [{ osnap: 13, geometry: '2DE' }, { osnap: 1, geometry: '2DE', param: 1 }])],
    )],
  ];
  for (const [name, text] of fixedCases) {
    it(`stays a fixed dimension when ${name}`, () => {
      const doc = parseDxf(text);
      const d = dims(doc)[0];
      for (const e of dims(doc)) expect(linked(e)).toBe(false);
      // Not linked to anything else either: editing the line leaves the dimension as it was.
      const after = editAll(doc, (e) => (e.type === 'line' ? { ...e, p2: { x: 60, y: 0 } } : e));
      expect(valueOf(after, dims(after)[0])).toBeCloseTo(valueOf(doc, d), 6);
      expect(dims(after)[0]).toEqual(dims(doc)[0]);
    });
  }
});

describe('dimension links read from DWG', () => {
  it('reads the links Desk2D wrote, and keeps them through a second save', async () => {
    const doc = parseDxf(linkedLinear());
    let back = doc;
    for (let i = 0; i < 2; i++) back = (await parseDwg(writeDwgR2000(back), 'links.dwg')).doc;
    const [d] = dims(back);
    expect(linked(d)).toBe(true);
    const after = editAll(back, (e) => (e.type === 'line' ? { ...e, p2: { x: 60, y: 0 } } : e));
    expect(valueOf(after, dims(after)[0])).toBeCloseTo(60, 3);
  });

  it('the shared reading step leaves unclear or missing links fixed', () => {
    const doc = parseDxf(dxf([lineAt('2D7', [], 0, 0, 40, 0), linearDim('2DD', null, null, 0, 0, 40, 0, -10)], []));
    const byHandle = new Map<string, CadEntity[]>([['2D7', [doc.entities[0]]], ['2DD', [doc.entities[1]]]]);
    const good: FileDimAssoc = { associativity: 3, refs: [
      { osnap: 13, geometry: '2D7', gsMarker: 0, param: 0, point: { x: NaN, y: NaN } },
      { osnap: 1, geometry: '2D7', gsMarker: 0, param: 1, point: { x: NaN, y: NaN } },
    ] };
    const variants: FileDimAssoc[] = [
      { ...good, refs: [good.refs[0], { ...good.refs[1], geometry: 'FFFF' }] },
      { ...good, refs: [good.refs[0], { ...good.refs[1], unclear: true }] },
      { ...good, transSpace: true },
      { ...good, associativity: 1 },
    ];
    for (const assoc of variants) {
      const copy: CadDocument = { ...doc, entities: [...doc.entities] };
      expect(applyFileDimensionAssociations(copy, [{ dimension: '2DD', assoc }], byHandle)).toBe(0);
      expect(linked(dims(copy)[0])).toBe(false);
    }
    const copy: CadDocument = { ...doc, entities: [...doc.entities] };
    expect(applyFileDimensionAssociations(copy, [{ dimension: '2DD', assoc: good }], byHandle)).toBe(1);
  });
});

describe('dimensions without a link are not changed by opening or saving (Krav 4)', () => {
  // The line was made longer after the dimension: the file's dimension still says 40, with its own text and place.
  const handEdited = () => dxf(
    [lineAt('2D7', [], 0, 0, 55, 0),
      linearDim('2DD', null, null, 0, 0, 40, 0, -10, [[1, 'approx. <>']]),
      linearDim('2DE', null, null, 0, 0, 40, 0, -20).map(([c, v]): [number, string | number] => (c === 70 ? [70, 32 | 128] : c === 11 ? [11, 70] : [c, v]))],
    [],
  );

  it('keeps the text, the place and the measured points of an unlinked dimension on open', () => {
    const doc = parseDxf(handEdited());
    const [a, b] = dims(doc);
    expect(linked(a) || linked(b)).toBe(false);
    expect(a.textOverride ?? '').toContain('approx.');
    expect(valueOf(doc, a)).toBeCloseTo(40, 6);
    expect(valueOf(doc, b)).toBeCloseTo(40, 6);
    expect(b.p2).toEqual({ x: 40, y: 0 });
  });

  it('open and save as DXF and DWG gives the same dimension values', async () => {
    const doc = parseDxf(handEdited());
    const viaDxf = parseDxf(writeDxf(doc));
    const viaDwg = (await parseDwg(writeDwgR2000(doc), 'same.dwg')).doc;
    for (const back of [viaDxf, viaDwg]) {
      const before = dims(doc), after = dims(back);
      expect(after).toHaveLength(before.length);
      for (let i = 0; i < before.length; i++) {
        expect(valueOf(back, after[i])).toBeCloseTo(valueOf(doc, before[i]), 6);
        expect(after[i].textPos.x).toBeCloseTo(before[i].textPos.x, 6);
        expect(after[i].textPos.y).toBeCloseTo(before[i].textPos.y, 6);
        expect(after[i].textOverride).toBe(before[i].textOverride);
        expect(linked(after[i])).toBe(false);
      }
    }
  });
});
