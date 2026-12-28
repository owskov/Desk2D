import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  createDefaultLayouts,
  explodeEntity,
  formatEntityListReport,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type LayoutConfig,
} from '@core/index';
import { editDimTolerance } from '@core/annotationOps';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { parseDwg } from '../dwg/reader';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportDocumentToSvg } from '../export/svgExporter';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';

/**
 * Angular dimension tolerances (DIMAUNIT 0/1/2/3, DIMADEC vs DIMTDEC, DIMAZIN) and alternate-unit DIMAPOST
 * (prefix+suffix, legacy beta.30/beta.38 `<>  in`, and already-saved buggy `.f2d`/DXF/DWG files).
 * Facit verified in AutoCAD LT 2027 Core Console on synthetic drawings.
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

function angDim(
  id: number,
  deg: number,
  cy: number,
  dstyle: DstyleEntry[] = [],
  style = 'BASE',
): Array<string | number> {
  const rad = (deg * Math.PI) / 180;
  const r = 40;
  const mid = rad / 2;
  return [
    0, 'DIMENSION', 5, (0x330 + id).toString(16).toUpperCase(), 8, '0', 2, `*D${id}`,
    10, 10 + 25 * Math.cos(mid), 20, cy + 25 * Math.sin(mid), 30, 0,
    11, 10 + 25 * Math.cos(mid), 21, cy + 25 * Math.sin(mid), 31, 0,
    70, 37,
    3, style,
    100, 'AcDb3PointAngularDimension',
    13, 10 + r, 23, cy, 33, 0,
    14, 10 + r * Math.cos(rad), 24, cy + r * Math.sin(rad), 34, 0,
    15, 10, 25, cy, 35, 0,
    ...dstyleXdata(dstyle),
  ];
}

function linDim(
  id: number,
  len: number,
  y: number,
  dstyle: DstyleEntry[] = [],
  style = 'BASE',
): Array<string | number> {
  return [
    0, 'DIMENSION', 5, (0x220 + id).toString(16).toUpperCase(), 8, '0', 2, `*D${id}`,
    10, len, 20, y + 10, 30, 0,
    11, len / 2, 21, y + 10, 31, 0,
    70, 32,
    3, style,
    100, 'AcDbAlignedDimension',
    13, 0, 23, y, 33, 0,
    14, len, 24, y, 34, 0,
    50, 0,
    100, 'AcDbRotatedDimension',
    ...dstyleXdata(dstyle),
  ];
}

const dimsOf = (doc: CadDocument): DimensionEntity[] =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const labelsOf = (doc: CadDocument): string[] =>
  dimsOf(doc).map((d) => computeDimensionGeometry(d, doc).label);

const pdfLayoutFor = (doc: CadDocument): LayoutConfig => ({
  ...(doc.layouts[0] ?? createDefaultLayouts()[0]),
  paperSize: 'A3',
  orientation: 'landscape',
  scale: 0,
  viewports: [],
  showTitleBlock: false,
});

function baseAngularDxf(entities: Array<Array<string | number>>): string {
  return dxf([
    0, 'SECTION', 2, 'HEADER',
    9, '$ACADVER', 1, 'AC1015',
    9, '$INSUNITS', 70, 4,
    9, '$DIMSTYLE', 2, 'BASE',
    9, '$DIMDEC', 70, 4,
    9, '$DIMDSEP', 70, 46,
    0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES',
    0, 'TABLE', 2, 'DIMSTYLE', 70, 1,
    0, 'DIMSTYLE', 2, 'BASE', 70, 0, 140, 2.5, 41, 2.5, 271, 4, 278, 46,
    0, 'ENDTAB',
    0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES',
    ...entities.flat(),
    0, 'ENDSEC',
    0, 'EOF',
  ]);
}

describe('Angular dimension tolerances (AutoCAD LT 2027 facit)', () => {
  it('applies DIMTP/DIMTM in the displayed angular unit across deg, DMS, gon and rad for symmetrical, deviation and limits', async () => {
    const cases: Array<[DstyleEntry[], string]> = [
      // Degrees (DIMAUNIT=0)
      [[[275, 1070, 0], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '90.00000° ±0.25000°'],
      [[[275, 1070, 0], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '90.00000° +0.25000°/-0.12500°'],
      [[[275, 1070, 0], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25]], '90.25000°/89.75000°'],
      [[[275, 1070, 0], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '90.25000°/89.87500°'],
      // DMS (DIMAUNIT=1)
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], `90°0'0.0" ±0°15'0.0"`],
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], `90°0'0.0" +0°15'0.0"/-0°7'30.0"`],
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0]], `90°0'0.0" +0°15'0.0"/0°0'0.0"`],
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, -0.1]], `90°0'0.0" +0°15'0.0"/+0°6'0.0"`],
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25]], `90°15'0.0"/89°45'0.0"`],
      [[[275, 1070, 1], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], `90°15'0.0"/89°52'30.0"`],
      // Gon / Gradians (DIMAUNIT=2)
      [[[275, 1070, 2], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '100.00000g ±0.25000g'],
      [[[275, 1070, 2], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '100.00000g +0.25000g/-0.12500g'],
      [[[275, 1070, 2], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25]], '100.25000g/99.75000g'],
      [[[275, 1070, 2], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '100.25000g/99.87500g'],
      // Radians (DIMAUNIT=3)
      [[[275, 1070, 3], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '1.57080r ±0.25000r'],
      [[[275, 1070, 3], [179, 1070, 5], [272, 1070, 5], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '1.57080r +0.25000r/-0.12500r'],
      [[[275, 1070, 3], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25]], '1.82080r/1.32080r'],
      [[[275, 1070, 3], [179, 1070, 5], [272, 1070, 5], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '1.82080r/1.44580r'],
    ];

    const src = baseAngularDxf(cases.map(([ds], i) => angDim(i + 1, 90, i * 60, ds)));
    const expected = cases.map(([, label]) => label);
    const doc = parseDxf(src, 'angular-tol-facit.dxf');
    expect(labelsOf(doc)).toEqual(expected);

    // EXPLODE and LIST parity
    const dims = dimsOf(doc);
    for (let i = 0; i < dims.length; i++) {
      const exploded = explodeEntity(dims[i], doc) ?? [];
      expect(exploded.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => e.text)).toContain(expected[i]);
      expect(formatEntityListReport(dims[i], doc).join('\n')).toContain(`Text="${expected[i]}"`);
    }

    // SVG and PDF parity
    const svg = exportDocumentToSvg(doc);
    for (const sample of ['1.82080r/1.32080r', '100.25000g/99.75000g', '90°0&apos;0.0&quot; +0°15&apos;0.0&quot;/-0°7&apos;30.0&quot;', '90.25000°/89.75000°']) {
      expect(svg).toContain(sample);
    }
    const layout = pdfLayoutFor(doc);
    doc.layouts = [layout];
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
    for (const sample of ['1.82080r/1.32080r', '100.25000g/99.75000g', `90\\2600'0.0" +0\\26015'0.0"/-0\\2607'30.0"`, '90.25000\\260/89.75000\\260']) {
      expect(pdf).toContain(sample);
    }
    const multiPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc));
    expect(multiPdf).toContain('1.82080r/1.32080r');
    expect(multiPdf).toContain('100.25000g/99.75000g');

    // Round-trip twice through F2D, DXF, DWG
    const f2d2 = deserializeProject(serializeProject(deserializeProject(serializeProject(doc), 'a1.f2d')), 'a2.f2d');
    expect(labelsOf(f2d2)).toEqual(expected);

    const reDxf2 = parseDxf(writeDxf(parseDxf(writeDxf(doc), 'a1.dxf')), 'a2.dxf');
    expect(labelsOf(reDxf2)).toEqual(expected);

    const reDwg1 = (await parseDwg(writeDwgR2000(doc), 'a1.dwg')).doc;
    const reDwg2 = (await parseDwg(writeDwgR2000(reDwg1), 'a2.dwg')).doc;
    expect(labelsOf(reDwg2)).toEqual(expected);
  });

  it('edits and resets angular decimals independently of a received linear tolerance precision', async () => {
    const source = baseAngularDxf([angDim(1, 90, 0, [
      [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25],
    ])]);
    const doc = parseDxf(source, 'angle.dxf');
    const changed = editDimTolerance(dimsOf(doc)[0], doc, 'tolerancePrecision', 3);
    doc.entities = [changed];
    for (const copy of [doc, parseDxf(writeDxf(doc)), (await parseDwg(writeDwgR2000(doc), 'angle.dwg')).doc]) {
      expect(labelsOf(copy)).toEqual(['90.000° ±0.250°']);
      expect(dimsOf(copy)[0].styleOverrides?.tolerancePrecision).toBe(4);
      const reset = editDimTolerance(dimsOf(copy)[0], copy, 'tolerancePrecision', undefined);
      expect(reset.styleOverrides?.angularPrecision).toBeUndefined();
      expect(reset.styleOverrides?.tolerancePrecision).toBe(4);
      expect(computeDimensionGeometry(reset, copy).label).toBe('90.00° ±0.25°');
    }
  });

  it('uses DIMADEC (not DIMTDEC) and applies DIMAZIN for angular tolerances across all angular units', () => {
    const cases: Array<[DstyleEntry[], string]> = [
      // DIMADEC=2, DIMTDEC=4 -> must use 2 decimals (DIMADEC)
      [[[275, 1070, 0], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '90.00° ±0.25°'],
      [[[275, 1070, 0], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '90.00° +0.25°/-0.13°'],
      [[[275, 1070, 0], [179, 1070, 2], [272, 1070, 4], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '90.25°/89.88°'],
      [[[275, 1070, 1], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], `90°0' ±0°15'`],
      [[[275, 1070, 1], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], `90°0' +0°15'/-0°8'`],
      [[[275, 1070, 1], [179, 1070, 2], [272, 1070, 4], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], `90°15'/89°53'`],
      [[[275, 1070, 2], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '100.00g +0.25g/-0.13g'],
      [[[275, 1070, 2], [179, 1070, 2], [272, 1070, 4], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '100.25g/99.88g'],
      [[[275, 1070, 3], [179, 1070, 2], [272, 1070, 4], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.125]], '1.57r +0.25r/-0.13r'],
      [[[275, 1070, 3], [179, 1070, 2], [272, 1070, 4], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '1.82r/1.45r'],
      // DIMADEC=4, DIMTDEC=2 -> must use 4 decimals (DIMADEC)
      [[[275, 1070, 0], [179, 1070, 4], [272, 1070, 2], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '90.0000° ±0.2500°'],
      [[[275, 1070, 3], [179, 1070, 4], [272, 1070, 2], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.125]], '1.8208r/1.4458r'],
      // DIMAZIN=2 + comma decimal separator on angular tolerances
      [[[275, 1070, 0], [179, 1070, 4], [272, 1070, 4], [79, 1070, 2], [278, 1070, 44], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '90° ±0,25°'],
      [[[275, 1070, 2], [179, 1070, 4], [272, 1070, 4], [79, 1070, 2], [278, 1070, 44], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '100g ±0,25g'],
      [[[275, 1070, 3], [179, 1070, 4], [272, 1070, 4], [79, 1070, 2], [278, 1070, 44], [71, 1070, 1], [72, 1070, 0], [47, 1040, 0.25], [48, 1040, 0.25]], '1,5708r ±0,25r'],
      [[[275, 1070, 3], [179, 1070, 4], [272, 1070, 4], [79, 1070, 2], [278, 1070, 44], [71, 1070, 0], [72, 1070, 1], [47, 1040, 0.25], [48, 1040, 0.25]], '1,8208r/1,3208r'],
    ];

    const src = baseAngularDxf(cases.map(([ds], i) => angDim(i + 1, 90, i * 60, ds)));
    const doc = parseDxf(src, 'angular-adec-azin.dxf');
    expect(labelsOf(doc)).toEqual(cases.map(([, label]) => label));
  });
});

describe('Alternate-unit DIMAPOST and legacy beta.30/beta.38 compatibility', () => {
  it('reads legacy beta.30/beta.38 DXF and DWG with leading-space altSuffix ("<>  in") as [4.000 in] without stray <>', async () => {
    // Exact pattern written by Desk2D beta.30 and beta.38 when altSuffix=" in", unitSuffix=" mm"
    const legacyDxf = dxf([
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 4,
      9, '$DIMSTYLE', 2, 'Metric',
      9, '$DIMDEC', 70, 3,
      9, '$DIMPOST', 1, '<>  mm',
      9, '$DIMALT', 70, 1,
      9, '$DIMALTF', 40, 1 / 25.4,
      9, '$DIMAPOST', 1, '<>  in',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'DIMSTYLE', 70, 1,
      0, 'DIMSTYLE', 2, 'Metric', 70, 0,
      3, '<>  mm', 4, '<>  in',
      140, 2.5, 41, 2.5, 143, 1 / 25.4, 170, 1, 271, 3,
      0, 'ENDTAB',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      ...linDim(1, 101.6, 0, [], 'Metric'),
      0, 'ENDSEC',
      0, 'EOF',
    ]);

    const fromDxf = parseDxf(legacyDxf, 'legacy-b38.dxf');
    expect(labelsOf(fromDxf)).toEqual(['101.600  mm [4.000 in]']);
    expect(exportDocumentToSvg(fromDxf)).toContain('[4.000 in]');
    expect(exportDocumentToSvg(fromDxf)).not.toContain('&lt;&gt;');
    const pdfText = new TextDecoder('latin1').decode(exportDocumentToPdf(fromDxf, pdfLayoutFor(fromDxf)));
    expect(pdfText).toContain('[4.000 in]');
    expect(pdfText).not.toContain('<>');

    // Round-trip through F2D, DXF and DWG stays clean and never re-emits <> in DIMAPOST
    const rtF2d = deserializeProject(serializeProject(fromDxf), 'rt.f2d');
    expect(labelsOf(rtF2d)).toEqual(['101.600  mm [4.000 in]']);
    const savedDxf = writeDxf(fromDxf);
    expect(savedDxf).not.toContain('<>  in');
    expect(labelsOf(parseDxf(savedDxf, 'rt.dxf'))).toEqual(['101.600  mm [4.000 in]']);
    const rtDwg = (await parseDwg(writeDwgR2000(fromDxf), 'rt.dwg')).doc;
    expect(labelsOf(rtDwg)).toEqual(['101.600  mm [4.000 in]']);

    // Simulate a legacy beta.38 DWG that stored DIMAPOST="<>  in" directly in the DWG DIMSTYLE record
    const buggyDoc = createBlankDocument('LegacyDwg', 'mm');
    buggyDoc.dimStyle = {
      ...buggyDoc.dimStyle,
      name: 'Metric',
      precision: 3,
      altUnits: true,
      altScale: 1 / 25.4,
      dimPost: '<>  mm',
      altPost: '<>  in',
    };
    buggyDoc.dimStyles = [buggyDoc.dimStyle];
    buggyDoc.entities = [{
      ...makeBaseProps(buggyDoc),
      id: 'd1',
      type: 'dimension',
      dimType: 'aligned',
      styleName: 'Metric',
      p1: { x: 0, y: 0 },
      p2: { x: 101.6, y: 0 },
      textPos: { x: 50.8, y: 15 },
    } as CadEntity];
    const legacyDwgBytes = writeDwgR2000(buggyDoc);
    const fromDwg = (await parseDwg(legacyDwgBytes, 'legacy-b38.dwg')).doc;
    expect(labelsOf(fromDwg)).toEqual(['101.600  mm [4.000 in]']);
  });

  it('heals already-saved .f2d files that persisted altPost="<>  in" on style or dimension overrides', async () => {
    const doc = createBlankDocument('SavedWithBug', 'mm');
    doc.dimStyle = {
      ...doc.dimStyle,
      name: 'Metric',
      precision: 3,
      unitSuffix: 'mm',
      dimPost: '<>  mm',
      altUnits: true,
      altScale: 1 / 25.4,
      altSuffix: 'in',
      altPost: '<>  in',
    };
    doc.dimStyles = [doc.dimStyle];
    doc.entities = [
      {
        ...makeBaseProps(doc),
        id: 'd-style',
        type: 'dimension',
        dimType: 'aligned',
        styleName: 'Metric',
        p1: { x: 0, y: 0 },
        p2: { x: 101.6, y: 0 },
        textPos: { x: 50.8, y: 15 },
      },
      {
        ...makeBaseProps(doc),
        id: 'd-override',
        type: 'dimension',
        dimType: 'aligned',
        styleName: 'Metric',
        p1: { x: 0, y: 30 },
        p2: { x: 101.6, y: 30 },
        textPos: { x: 50.8, y: 45 },
        styleOverrides: { altPost: '<>  in' },
      },
    ] as CadEntity[];

    const rawF2d = serializeProject(doc);
    expect(rawF2d).toContain('"altPost": "<>  in"');

    const loaded = deserializeProject(rawF2d, 'already-saved.f2d');
    expect(labelsOf(loaded)).toEqual(['101.600  mm [4.000 in]', '101.600  mm [4.000 in]']);
    expect(loaded.dimStyle.altPost).toBeUndefined();
    expect(loaded.dimStyle.altSuffix).toBe('in');

    // Re-saved DXF/DWG/F2D is permanently healed
    const resavedF2d = serializeProject(loaded);
    expect(resavedF2d).not.toContain('<>  in');
    const rtDxf = parseDxf(writeDxf(loaded), 'healed.dxf');
    expect(labelsOf(rtDxf)).toEqual(['101.600  mm [4.000 in]', '101.600  mm [4.000 in]']);
    const rtDwg = (await parseDwg(writeDwgR2000(loaded), 'healed.dwg')).doc;
    expect(labelsOf(rtDwg)).toEqual(['101.600  mm [4.000 in]', '101.600  mm [4.000 in]']);
  });

  it('preserves DIMAPOST with both prefix and suffix in HEADER, DIMSTYLE and DSTYLE, and preserves exact AutoCAD texts', async () => {
    // 1) HEADER-only $DIMAPOST with both prefix and suffix ("ALT [] in")
    const hdrOnlyDxf = dxf([
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 4,
      9, '$DIMDEC', 70, 3,
      9, '$DIMPOST', 1, '<> mm',
      9, '$DIMALT', 70, 1,
      9, '$DIMALTF', 40, 1 / 25.4,
      9, '$DIMALTD', 70, 3,
      9, '$DIMAPOST', 1, 'ALT [] in',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      ...linDim(1, 101.6, 0, [], 'ISO-25'),
      0, 'ENDSEC',
      0, 'EOF',
    ]);
    const fromHdr = parseDxf(hdrOnlyDxf, 'hdr-altpost.dxf');
    expect(labelsOf(fromHdr)).toEqual(['101.600 mm [ALT 4.000 in]']);
    const fromHdrDwg = (await parseDwg(writeDwgR2000(fromHdr), 'hdr-altpost.dwg')).doc;
    expect(labelsOf(fromHdrDwg)).toEqual(['101.600 mm [ALT 4.000 in]']);

    // 2) DIMSTYLE table and DSTYLE per-dimension variants matching AutoCAD LT 2027 facit
    const variantsDxf = dxf([
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 4,
      9, '$DIMSTYLE', 2, 'BASE',
      9, '$DIMDEC', 70, 3,
      0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'DIMSTYLE', 70, 2,
      0, 'DIMSTYLE', 2, 'BASE', 70, 0, 140, 2.5, 41, 2.5, 143, 1 / 25.4, 170, 1, 171, 3, 271, 3,
      0, 'DIMSTYLE', 2, 'ALTWRAP', 70, 0, 3, 'L=<> mm', 4, 'ALT [] in', 140, 2.5, 41, 2.5, 143, 1 / 25.4, 170, 1, 171, 3, 271, 3,
      0, 'ENDTAB',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      ...linDim(1, 101.6, 0, [], 'ALTWRAP'),
      ...linDim(2, 101.6, 20, [[4, 1000, ' in']], 'BASE'),
      ...linDim(3, 101.6, 40, [[4, 1000, '  in']], 'BASE'),
      ...linDim(4, 101.6, 60, [[4, 1000, '[] in']], 'BASE'),
      ...linDim(5, 101.6, 80, [[4, 1000, 'ALT [] in']], 'BASE'),
      ...linDim(6, 101.6, 100, [[4, 1000, 'ALT []']], 'BASE'),
      ...linDim(7, 101.6, 120, [[4, 1000, 'in']], 'BASE'),
      ...linDim(8, 101.6, 140, [[4, 1000, '.']], 'BASE'),
      0, 'ENDSEC',
      0, 'EOF',
    ]);
    const expected = [
      'L=101.600 mm [ALT 4.000 in]',
      '101.600 [4.000 in]',
      '101.600 [4.000  in]',
      '101.600 [4.000 in]',
      '101.600 [ALT 4.000 in]',
      '101.600 [ALT 4.000]',
      '101.600 [4.000in]',
      '101.600 [4.000]',
    ];
    const doc = parseDxf(variantsDxf, 'altpost-variants.dxf');
    expect(labelsOf(doc)).toEqual(expected);
    expect(labelsOf(parseDxf(writeDxf(doc), 'altpost-rt.dxf'))).toEqual(expected);
    expect(labelsOf((await parseDwg(writeDwgR2000(doc), 'altpost-rt.dwg')).doc)).toEqual(expected);
    expect(exportDocumentToSvg(doc)).toContain('L=101.600 mm [ALT 4.000 in]');
    expect(new TextDecoder('latin1').decode(exportDocumentToPdf(doc, pdfLayoutFor(doc)))).toContain('L=101.600 mm [ALT 4.000 in]');
  });

  it('keeps standard beta.38 files unchanged (clean suffix and .f2d leading-space suffix)', async () => {
    const cleanB38Dxf = dxf([
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 4,
      9, '$DIMSTYLE', 2, 'Metric',
      9, '$DIMDEC', 70, 3,
      9, '$DIMPOST', 1, '<> mm',
      9, '$DIMALT', 70, 1,
      9, '$DIMALTF', 40, 1 / 25.4,
      9, '$DIMAPOST', 1, '<> in',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'DIMSTYLE', 70, 1,
      0, 'DIMSTYLE', 2, 'Metric', 70, 0,
      3, '<> mm', 4, '<> in',
      140, 2.5, 41, 2.5, 143, 1 / 25.4, 170, 1, 271, 3,
      0, 'ENDTAB',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      ...linDim(1, 101.6, 0, [], 'Metric'),
      0, 'ENDSEC',
      0, 'EOF',
    ]);
    const doc = parseDxf(cleanB38Dxf, 'b38-clean.dxf');
    expect(labelsOf(doc)).toEqual(['101.600 mm [4.000 in]']);
    expect(labelsOf(parseDxf(writeDxf(doc), 'b38-clean-rt.dxf'))).toEqual(['101.600 mm [4.000 in]']);
    expect(labelsOf((await parseDwg(writeDwgR2000(doc), 'b38-clean-rt.dwg')).doc)).toEqual(['101.600 mm [4.000 in]']);

    // Beta.38 .f2d with explicit leading space in unitSuffix/altSuffix keeps exact spacing
    const f2dDoc = createBlankDocument('B38F2d', 'mm');
    f2dDoc.dimStyle = { ...f2dDoc.dimStyle, name: 'Metric', precision: 3, unitSuffix: ' mm', altUnits: true, altScale: 1 / 25.4, altSuffix: ' in' };
    f2dDoc.dimStyles = [f2dDoc.dimStyle];
    f2dDoc.entities = [{
      ...makeBaseProps(f2dDoc),
      id: 'd1',
      type: 'dimension',
      dimType: 'aligned',
      styleName: 'Metric',
      p1: { x: 0, y: 0 },
      p2: { x: 101.6, y: 0 },
      textPos: { x: 50.8, y: 15 },
    } as CadEntity];
    const reopenedF2d = deserializeProject(serializeProject(f2dDoc), 'b38.f2d');
    expect(labelsOf(reopenedF2d)).toEqual(['101.600  mm [4.000  in]']);
  });
});
