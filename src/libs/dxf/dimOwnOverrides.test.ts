import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  explodeEntity,
  formatEntityListReport,
  makeBaseProps,
  resolveDimStyle,
  setDimPropertyOverride,
  editDimTolerance,
  entityDistanceToPoint,
  selectedDimStyle,
  upsertDimStyle,
  setDimScaleOverride,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type LayoutConfig,
} from '@core/index';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { parseDwg } from '../dwg/reader';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportDocumentToSvg } from '../export/svgExporter';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';

/**
 * Per-dimension style overrides (`ACAD`/`DSTYLE` XDATA) across DXF, DWG, .f2d, screen/paper, PDF, SVG, EXPLODE,
 * LIST and Properties. Facit measured in AutoCAD LT 2027 Core Console (synthetic files).
 */
type DstyleEntry = [number, number, string | number];

const dxf = (rows: Array<string | number>) => rows.join('\n') + '\n';

function dstyleXdata(entries: readonly DstyleEntry[]): Array<string | number> {
  if (!entries.length) return [];
  const out: Array<string | number> = [1001, 'ACAD', 1000, 'DSTYLE', 1002, '{'];
  for (const [dimvar, code, val] of entries) out.push(1070, dimvar, code, val);
  out.push(1002, '}');
  return out;
}

function linDim(
  id: number,
  len: number,
  y: number,
  opts: { style?: string; override?: string; dstyle?: DstyleEntry[] } = {},
): Array<string | number> {
  return [
    0, 'DIMENSION', 5, (0x200 + id).toString(16).toUpperCase(), 8, '0', 2, `*D${id}`,
    10, len, 20, y + 5, 30, 0, 11, len / 2, 21, y + 5, 31, 0,
    70, 32,
    ...(opts.override !== undefined ? [1, opts.override] : []),
    3, opts.style ?? 'BASE',
    100, 'AcDbAlignedDimension', 13, 0, 23, y, 33, 0, 14, len, 24, y, 34, 0, 50, 0,
    100, 'AcDbRotatedDimension',
    ...dstyleXdata(opts.dstyle ?? []),
  ];
}

function angDim(
  id: number,
  deg: number,
  cy: number,
  opts: { style?: string; override?: string; dstyle?: DstyleEntry[] } = {},
): Array<string | number> {
  const rad = (deg * Math.PI) / 180;
  const r = 20;
  const mid = rad / 2;
  return [
    0, 'DIMENSION', 5, (0x300 + id).toString(16).toUpperCase(), 8, '0', 2, `*D${id}`,
    10, 120 + 25 * Math.cos(mid), 20, cy + 25 * Math.sin(mid), 30, 0,
    11, 120 + 25 * Math.cos(mid), 21, cy + 25 * Math.sin(mid), 31, 0,
    70, 32 | 5,
    ...(opts.override !== undefined ? [1, opts.override] : []),
    3, opts.style ?? 'BASE',
    100, 'AcDb3PointAngularDimension',
    13, 140, 23, cy, 33, 0,
    14, 120 + r * Math.cos(rad), 24, cy + r * Math.sin(rad), 34, 0,
    15, 120, 25, cy, 35, 0,
    ...dstyleXdata(opts.dstyle ?? []),
  ];
}

function ordDim(
  id: number,
  isX: boolean,
  fx: number,
  fy: number,
  opts: { style?: string; override?: string; dstyle?: DstyleEntry[] } = {},
): Array<string | number> {
  const lx = isX ? fx : fx + 15;
  const ly = isX ? fy + 15 : fy;
  return [
    0, 'DIMENSION', 5, (0x400 + id).toString(16).toUpperCase(), 8, '0', 2, `*D${id}`,
    10, 0, 20, 0, 30, 0, 11, lx, 21, ly, 31, 0,
    70, 32 | 6 | (isX ? 64 : 0),
    ...(opts.override !== undefined ? [1, opts.override] : []),
    3, opts.style ?? 'BASE',
    100, 'AcDbOrdinateDimension',
    13, fx, 23, fy, 33, 0, 14, lx, 24, ly, 34, 0,
    ...dstyleXdata(opts.dstyle ?? []),
  ];
}

function suiteDxf(dims: Array<Array<string | number>>): string {
  return dxf([
    0, 'SECTION', 2, 'HEADER',
    9, '$ACADVER', 1, 'AC1015',
    9, '$INSUNITS', 70, 4,
    9, '$DIMSTYLE', 2, 'BASE',
    9, '$DIMDEC', 70, 2,
    9, '$DIMDSEP', 70, 44,
    0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES',
    0, 'TABLE', 2, 'DIMSTYLE', 70, 2,
    0, 'DIMSTYLE', 2, 'BASE', 70, 0, 140, 2.5, 41, 2.5, 271, 2, 278, 44,
    0, 'DIMSTYLE', 2, 'TOLSTYLE', 70, 0, 3, '<> mm', 140, 2.5, 41, 2.5, 47, 0.1, 48, 0.1, 71, 1, 72, 0, 143, 1 / 25.4, 170, 1, 271, 2, 278, 44,
    0, 'ENDTAB',
    0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    ...dims.flat(),
    0, 'ENDSEC',
    0, 'EOF',
  ]);
}

const dimEntities = (doc: CadDocument): DimensionEntity[] =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const dimLabels = (doc: CadDocument): string[] =>
  dimEntities(doc).map((d) => computeDimensionGeometry(d, doc).label);

/** Build the 24-case AutoCAD LT facit drawing (synthetic DXF). */
function buildFacitSuite(): { dxfText: string; expected: string[] } {
  const cases: Array<[Array<string | number>, string]> = [
    // 01 Symmetrical tolerance
    [linDim(1, 13.25, 0, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.05], [48, 1040, 0.05]] }), '13,25 ±0,05'],
    // 02 Deviation tolerance
    [linDim(2, 14.125, 20, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.1], [48, 1040, 0.05]] }), '14,13 +0,10/-0,05'],
    // 03 Deviation + own tolerance precision DIMTDEC=3
    [linDim(3, 20, 40, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.1], [48, 1040, 0.05], [272, 1070, 3]] }), '20,00 +0,100/-0,050'],
    // 04 Symmetrical + own tolerance precision DIMTDEC=1 (explicit DIMTDEC rounds as AutoCAD)
    [linDim(4, 20, 60, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.05], [48, 1040, 0.05], [272, 1070, 1]] }), '20,00 ±0,1'],
    // 05 Limits
    [linDim(5, 15.5, 80, { dstyle: [[71, 1070, 0], [72, 1070, 1], [47, 1040, 0.1], [48, 1040, 0.05]] }), '15,60/15,45'],
    // 06 Limits + own tolerance precision DIMTDEC=3
    [linDim(6, 15.5, 100, { dstyle: [[71, 1070, 0], [72, 1070, 1], [47, 1040, 0.025], [48, 1040, 0.025], [272, 1070, 3]] }), '15,525/15,475'],
    // 07 Alternate units with DIMAPOST=" in" and DIMALTD=3
    [linDim(7, 16.75, 120, { dstyle: [[170, 1070, 1], [143, 1040, 1 / 25.4], [171, 1070, 3], [4, 1000, ' in']] }), '16,75 [0,659 in]'],
    // 08 Alternate units without DIMAPOST and with DIMALTD=3
    [linDim(8, 16.75, 140, { dstyle: [[170, 1070, 1], [143, 1040, 1 / 25.4], [171, 1070, 3]] }), '16,75 [0,659]'],
    // 09 Suffix DIMPOST="<> mm"
    [linDim(9, 21.5, 160, { dstyle: [[3, 1000, '<> mm']] }), '21,50 mm'],
    // 10 Prefix DIMPOST="CA. <>"
    [linDim(10, 25, 180, { dstyle: [[3, 1000, 'CA. <>']] }), 'CA. 25,00'],
    // 11 Prefix + suffix DIMPOST="MIN <> mm"
    [linDim(11, 30, 200, { dstyle: [[3, 1000, 'MIN <> mm']] }), 'MIN 30,00 mm'],
    // 12 Plain suffix without <>: DIMPOST="mm"
    [linDim(12, 35, 220, { dstyle: [[3, 1000, 'mm']] }), '35,00mm'],
    // 13 Precision + rounding + zero suppression + linear factor
    [linDim(13, 5.18, 240, { dstyle: [[144, 1040, 2], [45, 1040, 0.25], [271, 1070, 3], [78, 1070, 8]] }), '10,25'],
    // 14 Angular DMS degrees + minutes
    [angDim(14, 45.5, 0, { dstyle: [[275, 1070, 1], [179, 1070, 2]] }), `45°30'`],
    // 15 Angular DMS degrees + minutes + seconds
    [angDim(15, 45 + 30 / 60 + 15 / 3600, 40, { dstyle: [[275, 1070, 1], [179, 1070, 4]] }), `45°30'15"`],
    // 16 Angular DMS decimal seconds
    [angDim(16, 45 + 30 / 60 + 15.3 / 3600, 80, { dstyle: [[275, 1070, 1], [179, 1070, 6]] }), `45°30'15.30"`],
    // 17 Angular gradians & radians
    [angDim(17, 45, 120, { dstyle: [[275, 1070, 2], [179, 1070, 2]] }), '50,00g'],
    [angDim(18, 90, 160, { dstyle: [[275, 1070, 3], [179, 1070, 3]] }), '1,571r'],
    // 19 Angular with tolerance
    [angDim(19, 45.5, 200, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25], [179, 1070, 2], [272, 1070, 2]] }), '45,50° ±0,25°'],
    // 20 Architectural 12.5" -> 1'-0 1/2"
    [linDim(20, 12.5, 260, { dstyle: [[277, 1070, 4], [271, 1070, 3]] }), `1'-0 1/2"`],
    // 21 Architectural 0.5" with DIMZIN=0 vs DIMZIN=1
    [linDim(21, 0.5, 280, { dstyle: [[277, 1070, 4], [271, 1070, 3], [78, 1070, 0]] }), `1/2"`],
    [linDim(22, 0.5, 300, { dstyle: [[277, 1070, 4], [271, 1070, 3], [78, 1070, 1]] }), `0'-0 1/2"`],
    // 22 Received ordinate without X=/Y= and received ordinate with own tolerance
    [ordDim(23, true, 17.5, 320), '17,50'],
    [ordDim(24, false, 17.5, 350, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.05], [48, 1040, 0.05]] }), '350,00 ±0,05'],
    // 23 Manual override text unchanged, <> placeholder uses overrides
    [linDim(25, 19.5, 370, { override: '12.5 MAX', dstyle: [[71, 1070, 1], [47, 1040, 0.05], [48, 1040, 0.05], [3, 1000, '<> mm']] }), '12.5 MAX'],
    [linDim(26, 18.5, 390, { override: '<> TYP', dstyle: [[71, 1070, 1], [47, 1040, 0.05], [48, 1040, 0.05]] }), '18,50 ±0,05 TYP'],
    // 24 Style TOLSTYLE cleared on dimension (DIMTOL=0, DIMALT=0, DIMPOST="") and partial override (DIMTP=0.2)
    [linDim(27, 50, 410, { style: 'TOLSTYLE', dstyle: [[71, 1070, 0], [72, 1070, 0], [170, 1070, 0], [3, 1000, '']] }), '50,00'],
    [linDim(28, 50, 430, { style: 'TOLSTYLE', dstyle: [[47, 1040, 0.2]] }), '50,00 mm +0,20/-0,10 [1,97]'],
  ];
  return {
    dxfText: suiteDxf(cases.map(([rows]) => rows)),
    expected: cases.map(([, label]) => label),
  };
}

describe('Per-dimension DSTYLE overrides (facit from AutoCAD LT 2027)', () => {
  it('reads and formats every per-dimension override from DXF', () => {
    const { dxfText, expected } = buildFacitSuite();
    const doc = parseDxf(dxfText, 'facit-egne.dxf');
    expect(dimLabels(doc)).toEqual(expected);
  });

  it('shows identical text in EXPLODE, LIST, SVG, PDF and paper viewports', () => {
    const { dxfText, expected } = buildFacitSuite();
    const doc = parseDxf(dxfText, 'parity.dxf');
    const dims = dimEntities(doc);

    // EXPLODE and LIST match computeDimensionGeometry().label for every dimension
    for (let i = 0; i < dims.length; i++) {
      const want = expected[i];
      const exploded = explodeEntity(dims[i], doc) ?? [];
      const texts = exploded.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text);
      expect(texts).toContain(want);
      const listText = formatEntityListReport(dims[i], doc).join('\n');
      expect(listText).toContain(`Text="${want}"`);
    }

    // SVG export contains tolerances, limits, alt units, prefix/suffix, DMS, architectural and plain ordinate
    const svg = exportDocumentToSvg(doc);
    for (const sample of ['13,25 ±0,05', '14,13 +0,10/-0,05', '15,60/15,45', '16,75 [0,659 in]', 'MIN 30,00 mm', '45°30&apos;', '1&apos;-0 1/2&quot;', '17,50', '12.5 MAX']) {
      expect(svg).toContain(sample);
    }

    // Paper-space dimension with own tolerance renders identically in PDF export
    const paperDim: DimensionEntity = {
      ...makeBaseProps(doc),
      id: 'paper-tol',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 10, y: 10 },
      p2: { x: 23.25, y: 10 },
      textPos: { x: 16, y: 15 },
      styleOverrides: { toleranceMode: 'symmetrical', toleranceUpper: 0.05, toleranceLower: 0.05, dimPost: 'CA. <> mm' },
    };
    const layout: LayoutConfig = {
      ...doc.layouts[0],
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 0,
      viewports: [],
      paperEntities: [paperDim],
      showTitleBlock: false,
    };
    doc.layouts = [layout];
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
    for (const sample of ['13,25 \\2610,05', '14,13 +0,10/-0,05', '15,60/15,45', '16,75 [0,659 in]', 'MIN 30,00 mm', `45\\26030'`, `1'-0 1/2"`, '17,50', '12.5 MAX']) {
      expect(pdf).toContain(sample);
    }
    const multiPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc));
    expect(multiPdf).toContain('CA. 13,25 \\2610,05 mm');
  });

  it('edits and removes existing per-dimension overrides in Properties without disturbing tolerance overrides', () => {
    const { dxfText } = buildFacitSuite();
    const doc = parseDxf(dxfText, 'props.dxf');
    const tolDim = dimEntities(doc)[0]; // 13,25 ±0,05 (BASE style: precision=2, textHeight=2.5, scale=1)
    expect(computeDimensionGeometry(tolDim, doc).label).toBe('13,25 ±0,05');

    // Edit precision override to 3 -> label updates while tolerance override stays
    const prec3 = setDimPropertyOverride(tolDim, doc, 'precision', 3);
    expect(prec3.styleOverrides?.precision).toBe(3);
    expect(computeDimensionGeometry(prec3, doc).label).toBe('13,250 ±0,050');

    // Reset precision back to base style (2) -> precision override key is removed, tolerance override stays
    const precReset = setDimPropertyOverride(prec3, doc, 'precision', 2);
    expect(precReset.styleOverrides?.precision).toBeUndefined();
    expect(precReset.styleOverrides?.toleranceMode).toBe('symmetrical');
    expect(computeDimensionGeometry(precReset, doc).label).toBe('13,25 ±0,05');

    // Edit and remove textHeight and dimScale overrides on a plain dimension
    const plain = dimEntities(doc)[22];
    const tall = setDimPropertyOverride(plain, doc, 'textHeight', 5);
    expect(tall.styleOverrides?.textHeight).toBe(5);
    const tallReset = setDimPropertyOverride(tall, doc, 'textHeight', 2.5);
    expect(tallReset.styleOverrides).toBeUndefined();

    const scaled = setDimScaleOverride(plain, doc, 2);
    expect(scaled.dimScale).toBe(2);
    const scaledReset = setDimScaleOverride(scaled, doc, 1);
    expect(scaledReset.dimScale).toBeUndefined();
    expect(resolveDimStyle(tallReset, doc).textHeight).toBe(2.5);
  });

  it('survives saving and reopening twice in .f2d, DXF and DWG without loss or duplication', async () => {
    const { dxfText, expected } = buildFacitSuite();
    const opened = parseDxf(dxfText, 'roundtrip.dxf');
    expect(dimLabels(opened)).toEqual(expected);

    // .f2d twice
    const f2d1 = deserializeProject(serializeProject(opened), 'rt1.f2d');
    const f2d2 = deserializeProject(serializeProject(f2d1), 'rt2.f2d');
    expect(dimLabels(f2d1)).toEqual(expected);
    expect(dimLabels(f2d2)).toEqual(expected);

    // DXF twice (second save and third save are byte-identical)
    const dxf1 = writeDxf(opened);
    const reDxf1 = parseDxf(dxf1, 'rt1.dxf');
    expect(dimLabels(reDxf1)).toEqual(expected);
    const dxf2 = writeDxf(reDxf1);
    const reDxf2 = parseDxf(dxf2, 'rt2.dxf');
    expect(dimLabels(reDxf2)).toEqual(expected);
    expect(writeDxf(reDxf2)).toBe(dxf2);

    // DWG twice (native R2000 with EED)
    const dwg1 = writeDwgR2000(opened);
    const reDwg1 = (await parseDwg(dwg1, 'rt1.dwg')).doc;
    expect(dimLabels(reDwg1)).toEqual(expected);
    const dwg2 = writeDwgR2000(reDwg1);
    const reDwg2 = (await parseDwg(dwg2, 'rt2.dwg')).doc;
    expect(dimLabels(reDwg2)).toEqual(expected);
  });

  it('preserves non-ASCII DIMPOST prefix/suffix (e.g. Ø<> and µm) through DXF and DWG round-trip', async () => {
    const raw = suiteDxf([
      linDim(1, 25, 0, { dstyle: [[3, 1000, 'Ø<> µm']] }),
    ]);
    const opened = parseDxf(raw, 'nonascii.dxf');
    expect(dimLabels(opened)).toEqual(['Ø25,00 µm']);

    const reDxf = parseDxf(writeDxf(opened), 'nonascii-rt.dxf');
    expect(dimLabels(reDxf)).toEqual(['Ø25,00 µm']);

    const reDwg = (await parseDwg(writeDwgR2000(opened), 'nonascii-rt.dwg')).doc;
    expect(dimLabels(reDwg)).toEqual(['Ø25,00 µm']);
  });

  it('handles negative DIMTM, zero DIMTM, DIMAZIN and bracketed DIMAPOST like AutoCAD', () => {
    const raw = suiteDxf([
      linDim(1, 20, 0, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.05], [48, 1040, -0.02]] }),
      linDim(2, 20, 20, { dstyle: [[71, 1070, 1], [72, 1070, 0], [47, 1040, 0.05], [48, 1040, 0]] }),
      linDim(3, 16.75, 40, { dstyle: [[170, 1070, 1], [143, 1040, 1 / 25.4], [171, 1070, 3], [4, 1000, 'approx [] in']] }),
      angDim(4, 45.5, 0, { dstyle: [[275, 1070, 0], [179, 1070, 2], [79, 1070, 2]] }),
      angDim(5, 0.5, 40, { dstyle: [[275, 1070, 0], [179, 1070, 2], [79, 1070, 1]] }),
      angDim(6, 45.5, 80, { dstyle: [[275, 1070, 1], [179, 1070, 0]] }),
    ]);
    const doc = parseDxf(raw, 'edges.dxf');
    expect(dimLabels(doc)).toEqual([
      '20,00 +0,05/+0,02',
      '20,00 +0,05/0,00',
      '16,75 [approx 0,659 in]',
      '45,5°',
      ',50°',
      '46°',
    ]);
  });

  it('keeps X=/Y= on new Desk2D ordinates across .f2d, DXF and DWG while received ordinates stay plain', async () => {
    const doc = createBlankDocument('OrdMix', 'mm');
    const newOrd: DimensionEntity = {
      ...makeBaseProps(doc),
      id: 'ord-new',
      type: 'dimension',
      dimType: 'ordinate',
      ordinateAxis: 'x',
      p1: { x: 17.5, y: 10 },
      p2: { x: 17.5, y: 30 },
      textPos: { x: 17.5, y: 30 },
    };
    const recOrd: DimensionEntity = {
      ...makeBaseProps(doc),
      id: 'ord-rec',
      type: 'dimension',
      dimType: 'ordinate',
      ordinateAxis: 'y',
      ordinatePlain: true,
      p1: { x: 17.5, y: 42.5 },
      p2: { x: 40, y: 42.5 },
      textPos: { x: 40, y: 42.5 },
    };
    doc.entities = [newOrd, recOrd] as CadEntity[];
    expect(dimLabels(doc)).toEqual(['X=17.50', '42.50']);

    const reDxf = parseDxf(writeDxf(doc), 'ord-mix.dxf');
    expect(dimLabels(reDxf)).toEqual(['X=17.50', '42.50']);

    const reDwg = (await parseDwg(writeDwgR2000(doc), 'ord-mix.dwg')).doc;
    expect(dimLabels(reDwg)).toEqual(['X=17.50', '42.50']);
  });

  it('negative DIMLFAC uses |DIMLFAC| in paper space, 1 in model space, and preserves -50 on save (facit L1-L7)', async () => {
    const negDxf = dxf([
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 4,
      9, '$DIMSTYLE', 2, 'HDRNEG',
      9, '$DIMDEC', 70, 2,
      9, '$DIMLFAC', 40, -50,
      0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'DIMSTYLE', 70, 3,
      0, 'DIMSTYLE', 2, 'HDRNEG', 70, 0, 140, 2.5, 41, 2.5, 271, 2,
      0, 'DIMSTYLE', 2, 'PLAIN', 70, 0, 140, 2.5, 41, 2.5, 271, 2, 144, 1,
      0, 'DIMSTYLE', 2, 'NEGLFAC', 70, 0, 140, 2.5, 41, 2.5, 271, 2, 144, -50,
      0, 'ENDTAB',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // Model space: header (-50), style NEGLFAC (-50), own override (-50), positive override (2)
      ...linDim(1, 100, 0, { style: 'HDRNEG' }),
      ...linDim(2, 100, 20, { style: 'NEGLFAC' }),
      ...linDim(3, 100, 40, { style: 'PLAIN', dstyle: [[144, 1040, -50]] }),
      ...linDim(4, 100, 60, { style: 'PLAIN', dstyle: [[144, 1040, 2]] }),
      // Paper space (group 67 = 1): header (-50), style NEGLFAC (-50), own override (-50), positive override (2)
      0, 'DIMENSION', 5, '501', 67, 1, 8, '0', 10, 30, 20, 18, 30, 0, 11, 20, 21, 18, 31, 0, 70, 32, 3, 'HDRNEG',
      100, 'AcDbAlignedDimension', 13, 10, 23, 10, 33, 0, 14, 30, 24, 10, 34, 0, 50, 0, 100, 'AcDbRotatedDimension',
      0, 'DIMENSION', 5, '502', 67, 1, 8, '0', 10, 30, 20, 38, 30, 0, 11, 20, 21, 38, 31, 0, 70, 32, 3, 'NEGLFAC',
      100, 'AcDbAlignedDimension', 13, 10, 23, 30, 33, 0, 14, 30, 24, 30, 34, 0, 50, 0, 100, 'AcDbRotatedDimension',
      0, 'DIMENSION', 5, '503', 67, 1, 8, '0', 10, 30, 20, 58, 30, 0, 11, 20, 21, 58, 31, 0, 70, 32, 3, 'PLAIN',
      100, 'AcDbAlignedDimension', 13, 10, 23, 50, 33, 0, 14, 30, 24, 50, 34, 0, 50, 0, 100, 'AcDbRotatedDimension',
      ...dstyleXdata([[144, 1040, -50]]),
      0, 'DIMENSION', 5, '504', 67, 1, 8, '0', 10, 30, 20, 78, 30, 0, 11, 20, 21, 78, 31, 0, 70, 32, 3, 'PLAIN',
      100, 'AcDbAlignedDimension', 13, 10, 23, 70, 33, 0, 14, 30, 24, 70, 34, 0, 50, 0, 100, 'AcDbRotatedDimension',
      ...dstyleXdata([[144, 1040, 2]]),
      0, 'ENDSEC',
      0, 'EOF',
    ]);
    const doc = parseDxf(negDxf, 'neg-dimlfac.dxf');
    const paperDims = (d: CadDocument) =>
      (d.layouts[0]?.paperEntities ?? []).filter((e): e is DimensionEntity => e.type === 'dimension');
    const paperLabels = (d: CadDocument) => paperDims(d).map((e) => computeDimensionGeometry(e, d).label);

    expect(dimLabels(doc)).toEqual(['100.00', '100.00', '100.00', '200.00']);
    expect(paperLabels(doc)).toEqual(['1000.00', '1000.00', '1000.00', '40.00']);
    // Stored negative DIMLFAC values must stay -50 (never mutated to +50 or 1).
    expect(doc.dimStyle.linearFactor).toBe(-50);
    expect(doc.dimStyles?.find((s) => s.name === 'NEGLFAC')?.linearFactor).toBe(-50);
    expect(dimEntities(doc)[2].styleOverrides?.linearFactor).toBe(-50);
    expect(paperDims(doc)[2].styleOverrides?.linearFactor).toBe(-50);

    // PDF export (model + paper space) shows 100.00 / 1000.00 and never negative -5000.00 / -1000.00
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc));
    expect(pdf).toContain('(1000.00)');
    expect(pdf).not.toContain('(-5000.00)');
    expect(pdf).not.toContain('(-1000.00)');

    // Round-trip twice in .f2d, DXF and DWG: values stay positive on display and -50 in the file!
    const f2d2 = deserializeProject(serializeProject(deserializeProject(serializeProject(doc), 'n1.f2d')), 'n2.f2d');
    expect(dimLabels(f2d2)).toEqual(['100.00', '100.00', '100.00', '200.00']);
    expect(paperLabels(f2d2)).toEqual(['1000.00', '1000.00', '1000.00', '40.00']);
    expect(f2d2.dimStyle.linearFactor).toBe(-50);

    const dxf1 = writeDxf(doc);
    expect(dxf1).toMatch(/\$DIMLFAC\r?\n40\r?\n-50\b/);
    // The *D anonymous block text for paper-space dimensions must also carry 1000.00, not 20.00 or -1000.00.
    expect(dxf1).toContain('\n1000.00\n');
    expect(dxf1).not.toContain('-1000.00');
    expect(dxf1).not.toContain('-5000.00');
    const reDxf2 = parseDxf(writeDxf(parseDxf(dxf1, 'n1.dxf')), 'n2.dxf');
    expect(dimLabels(reDxf2)).toEqual(['100.00', '100.00', '100.00', '200.00']);
    expect(paperLabels(reDxf2)).toEqual(['1000.00', '1000.00', '1000.00', '40.00']);
    expect(reDxf2.dimStyle.linearFactor).toBe(-50);
    expect(reDxf2.dimStyles?.find((s) => s.name === 'NEGLFAC')?.linearFactor).toBe(-50);
    expect(dimEntities(reDxf2)[2].styleOverrides?.linearFactor).toBe(-50);
    expect(paperDims(reDxf2)[2].styleOverrides?.linearFactor).toBe(-50);

    const reDwg1 = (await parseDwg(writeDwgR2000(doc), 'n1.dwg')).doc;
    const reDwg2 = (await parseDwg(writeDwgR2000(reDwg1), 'n2.dwg')).doc;
    expect(dimLabels(reDwg2)).toEqual(['100.00', '100.00', '100.00', '200.00']);
    expect(paperLabels(reDwg2)).toEqual(['1000.00', '1000.00', '1000.00', '40.00']);
    expect(reDwg2.dimStyles?.find((s) => s.name === 'NEGLFAC')?.linearFactor).toBe(-50);
    expect(dimEntities(reDwg2)[2].styleOverrides?.linearFactor).toBe(-50);
    expect(paperDims(reDwg2)[2].styleOverrides?.linearFactor).toBe(-50);
  });
});

describe('Tolerance in Properties', () => {
  function pair() {
    const doc = parseDxf(suiteDxf([linDim(1, 20, 10), linDim(2, 40, 35)]), 'pair.dxf');
    const [hole, neighbour] = doc.entities as DimensionEntity[];
    return { doc, hole, neighbour };
  }

  it('keeps the neighbour and styles untouched, with a live fit and signed lower deviation', async () => {
    const { doc, hole, neighbour } = pair();
    const before = structuredClone(doc);
    let dim = editDimTolerance(hole, doc, 'toleranceMode', 'deviation');
    dim = editDimTolerance(dim, doc, 'toleranceUpper', 0.1);
    dim = editDimTolerance(dim, doc, 'toleranceLower', -0.02);
    expect(computeDimensionGeometry(dim, doc).label).toContain('+0,10/-0,02');
    dim = editDimTolerance(dim, doc, 'toleranceLower', 0);
    dim = editDimTolerance(dim, doc, 'tolerancePrecision', 1);
    dim = editDimTolerance(dim, doc, 'dimPost', 'H7');
    expect(doc).toEqual(before);
    expect(computeDimensionGeometry({ ...dim, p2: { x: 25, y: 10 } }, doc).label).toBe('25,00 +0,1/0,0 H7');
    doc.entities = [dim, neighbour];
    const expected = ['20,00 +0,1/0,0 H7', '40,00'];
    for (const d of [doc, deserializeProject(serializeProject(doc), 'pair.f2d'),
      parseDxf(writeDxf(doc), 'pair.dxf'), (await parseDwg(writeDwgR2000(doc), 'pair.dwg')).doc]) {
      expect(d.entities.filter(e => e.type === 'dimension').map(e => computeDimensionGeometry(e, d).label)).toEqual(expected);
    }
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 0, viewports: [] }));
    for (const value of expected) {
      expect(exportDocumentToSvg(doc)).toContain(value);
      expect(pdf).toContain(value);
    }
  });

  it('uses the selected named style, resets fields separately and keeps unrelated overrides', () => {
    const { doc, hole } = pair();
    const style = { ...doc.dimStyle, name: 'Shaft', dimPost: 'REF <> mm', toleranceMode: 'limits' as const,
      toleranceUpper: 0.12, toleranceLower: 0.04 };
    const saved = upsertDimStyle(doc, style);
    expect(saved.dimStyle).toBe(doc.dimStyle);
    const original = { ...hole, styleName: style.name, styleOverrides: { textHeight: 4 } };
    saved.entities = [original];
    expect(selectedDimStyle(saved, new Set([original.id]))).toEqual(style);
    let dim = editDimTolerance(original, saved, 'toleranceMode', 'symmetrical');
    dim = editDimTolerance(dim, saved, 'toleranceUpper', 0.2);
    dim = editDimTolerance(dim, saved, 'dimPost', 'g6');
    expect(computeDimensionGeometry(dim, saved).label).toBe('REF 20,00 ±0,20 g6');
    dim = editDimTolerance(dim, saved, 'dimPost', undefined);
    expect(resolveDimStyle(dim, saved).dimPost).toBe(style.dimPost);
    dim = editDimTolerance(dim, saved, 'toleranceUpper', undefined);
    expect(resolveDimStyle(dim, saved).toleranceUpper).toBe(0.12);
    dim = editDimTolerance(dim, saved, 'toleranceMode', undefined);
    expect(dim).toEqual(original);
    expect(editDimTolerance(dim, saved, 'tolerancePrecision', 9)).toBe(dim);
  });

  it('writes angular and tolerance digits in the header and styles and preserves received angular precision', () => {
    const source = suiteDxf([angDim(1, 45.125, 0), angDim(2, 45.125, 40, { dstyle: [[179, 1070, 4]] })]);
    const fresh = writeDxf(parseDxf(source, 'default.dxf'));
    expect(fresh).toMatch(/\$DIMADEC\s+70\s+2\s/);
    expect(fresh).toMatch(/\$DIMTDEC\s+70\s+2\s/);
    const received = source.replace('$DIMDEC', '$DIMADEC\n70\n3\n9\n$DIMDEC')
      .replace('BASE\n70\n0', 'BASE\n179\n3\n70\n0');
    const opened = parseDxf(received, 'received.dxf');
    expect(dimLabels(opened)).toEqual(['45,125°', '45,1250°']);
    const written = writeDxf(opened);
    expect(written).toMatch(/\$DIMADEC\s+70\s+3\s/);
    expect(written).toMatch(/\b179\s+3\s/);
    expect(dimLabels(parseDxf(written, 'reopened.dxf'))).toEqual(dimLabels(opened));
  });

  it('exports the precision actually used on angles and small automatic tolerances for native regeneration', async () => {
    const doc = parseDxf(suiteDxf([angDim(1, 45, 0), linDim(2, 20, 40)]), 'degrees.dxf');
    const [angle, linear] = dimEntities(doc);
    let a = editDimTolerance(angle, doc, 'toleranceMode', 'deviation');
    a = editDimTolerance(a, doc, 'toleranceUpper', 0.1);
    a = editDimTolerance(a, doc, 'tolerancePrecision', 1);
    const l = editDimTolerance(linear, doc, 'toleranceMode', 'symmetrical');
    doc.entities = [a, editDimTolerance(l, doc, 'toleranceUpper', 0.003)];
    const expected = ['45,0° +0,1°/0,0°', '20,00 ±0,003'];
    for (const reopened of [parseDxf(writeDxf(doc), 'degrees.dxf'), (await parseDwg(writeDwgR2000(doc), 'degrees.dwg')).doc]) {
      const [ang, lin] = dimEntities(reopened);
      expect(ang.styleOverrides?.angularPrecision).toBe(1);
      expect(lin.styleOverrides?.tolerancePrecision).toBe(3);
      expect(dimLabels(reopened)).toEqual(expected);
    }
    expect(dimLabels(doc)).toEqual(expected);
    expect(editDimTolerance(a, doc, 'tolerancePrecision', undefined).styleOverrides?.angularPrecision).toBeUndefined();
  });

  it('keeps the signed lower deviation through a visit to ± while exporting a symmetric pair', async () => {
    const { doc, hole } = pair();
    let dim = editDimTolerance(hole, doc, 'toleranceMode', 'deviation');
    dim = editDimTolerance(dim, doc, 'toleranceUpper', 0.1);
    dim = editDimTolerance(dim, doc, 'toleranceLower', 0);
    dim = editDimTolerance(dim, doc, 'toleranceMode', 'symmetrical');
    doc.entities = [dim];
    for (const d of [doc, parseDxf(writeDxf(doc), 'symmetric.dxf'), (await parseDwg(writeDwgR2000(doc), 'symmetric.dwg')).doc]) {
      expect(dimLabels(d)).toEqual(['20,00 ±0,10']);
    }
    const back = deserializeProject(serializeProject(doc), 'symmetric.f2d');
    dim = editDimTolerance(dimEntities(back)[0], back, 'toleranceMode', 'limits');
    expect(computeDimensionGeometry(dim, back).label).toBe('20,10/20,00');
    dim = editDimTolerance(dim, back, 'toleranceMode', 'deviation');
    expect(computeDimensionGeometry(dim, back).label).toBe('20,00 +0,10/0,00');
  });

  it('picks the upper part of dimension lettering above the line', () => {
    const { doc, neighbour } = pair();
    const g = computeDimensionGeometry(neighbour, doc);
    const h = resolveDimStyle(neighbour, doc).textHeight;
    expect(entityDistanceToPoint(neighbour, { x: g.textPoint.x, y: g.textPoint.y + h * 1.15 }, doc)).toBe(0);
  });

  it('preserves fixed text and unrelated values when mixing dimensions', () => {
    const { doc, hole } = pair();
    const fixed = { ...hole, textOverride: 'SEE NOTE' };
    expect(editDimTolerance(fixed, doc, 'toleranceUpper', 0.2)).toBe(fixed);
    for (const dimType of ['linear', 'aligned', 'radius', 'diameter', 'ordinate', 'jogged', 'angular', 'arcLength'] as const) {
      const d = { ...hole, dimType, p3: { x: 0, y: 30 }, styleOverrides: { toleranceLower: 0.04 } };
      const changed = editDimTolerance(d, doc, 'toleranceMode', 'deviation');
      const result = editDimTolerance(changed, doc, 'toleranceUpper', 0.1);
      expect(result.styleOverrides?.toleranceLower).toBe(0.04);
      expect(computeDimensionGeometry(result, doc).label).toContain('+0,10');
    }
  });
});
