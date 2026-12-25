import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry, createBlankDocument, makeBaseProps, parseCommandNumber, readCommandCommaMode, withTypedCommaMode,
  writeCommandCommaMode, type CadDocument, type CadEntity, type DimensionEntity, type LayoutConfig,
} from '@core/index';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { exportDocumentToSvg } from '../export/svgExporter';
import { parseDxf } from './parser';
import { writeDxf } from './writer';
import { parseDwg } from '../dwg/reader';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { deserializeProject, serializeProject } from '../export/projectIO';

/**
 * DIMDSEP through DXF and DWG. AutoCAD keeps the separator in the header ($DIMDSEP 70 = 44 for a comma), in each
 * DIMSTYLE (group 278, left out for a period) and on a single dimension as `ACAD`/`DSTYLE` `1070 278` + `1070 44`.
 * Desk2D must read all three, show the dimensions the same way and write them back, so a second save changes nothing.
 */
type Pair = [number, string];
function pairs(dxf: string): Pair[] {
  const lines = dxf.split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  return out;
}
function headerValue(dxf: string, name: string): string | undefined {
  const p = pairs(dxf);
  const i = p.findIndex(([c, v]) => c === 9 && v === name);
  return i >= 0 ? p[i + 1][1] : undefined;
}
function dimStyleRecords(dxf: string): Map<string, Map<number, string>> {
  const p = pairs(dxf);
  const out = new Map<string, Map<number, string>>();
  for (let i = 0; i < p.length; i++) {
    if (p[i][0] !== 0 || p[i][1] !== 'DIMSTYLE') continue;
    const rec = new Map<number, string>();
    for (let j = i + 1; j < p.length && p[j][0] !== 0; j++) rec.set(p[j][0], p[j][1]);
    if (rec.has(2)) out.set(rec.get(2)!, rec);
  }
  return out;
}
const labels = (doc: CadDocument) =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension').map((e) => computeDimensionGeometry(e, doc).label);

const dxf = (rows: Array<string | number>) => rows.join('\n') + '\n';
const DIM_ROWS = (style: string, length: number, y: number, xdata: Array<string | number> = []) => [
  0, 'DIMENSION', 8, '0', 2, '*D' + y, 10, length, 20, y + 5, 30, 0, 11, length / 2, 21, y + 5, 31, 0, 70, 32, 3, style,
  100, 'AcDbAlignedDimension', 13, 0, 23, y, 33, 0, 14, length, 24, y, 34, 0, 50, 0, 100, 'AcDbRotatedDimension', ...xdata,
];
const DSTYLE = (code: number) => [1001, 'ACAD', 1000, 'DSTYLE', 1002, '{', 1070, 278, 1070, code, 1002, '}'];
function autocadDxf(opts: { header?: number; style278?: number; dims: Array<Array<string | number>> }): string {
  return dxf([
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$DIMSTYLE', 2, 'ISO-25', 9, '$DIMDEC', 70, 2,
    ...(opts.header !== undefined ? [9, '$DIMDSEP', 70, opts.header] : []),
    0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'DIMSTYLE', 70, 1,
    0, 'DIMSTYLE', 2, 'ISO-25', 70, 0, 140, 2.5, 271, 2, ...(opts.style278 !== undefined ? [278, opts.style278] : []),
    0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...opts.dims.flat(), 0, 'ENDSEC', 0, 'EOF',
  ]);
}

describe('DIMDSEP in DXF', () => {
  it('reads the header: $DIMDSEP 44 shows 12,50 and makes new dimensions use the comma', () => {
    const doc = parseDxf(autocadDxf({ header: 44, style278: 44, dims: [DIM_ROWS('ISO-25', 12.5, 0)] }), 'h.dxf');
    expect(labels(doc)).toEqual(['12,50']);
    expect(doc.dimStyle.decimalSeparator).toBe(',');
  });

  it('reads DIMSTYLE group 278 and a dimension\'s own DSTYLE 278, which wins over its style', () => {
    const doc = parseDxf(autocadDxf({
      style278: 44,
      dims: [DIM_ROWS('ISO-25', 12.5, 0), DIM_ROWS('ISO-25', 22.5, 20, DSTYLE(46))],
    }), 's.dxf');
    expect(labels(doc)).toEqual(['12,50', '22.50']);
    const own = parseDxf(autocadDxf({ dims: [DIM_ROWS('ISO-25', 22.5, 20, DSTYLE(44))] }), 'o.dxf');
    expect(labels(own)).toEqual(['22,50']);
  });

  it('keeps old dimensions as AutoCAD shows them when only the header was switched to a comma', () => {
    // AutoCAD: DIMDSEP set without saving the style. Old dimensions follow the style (period), new ones the header.
    const doc = parseDxf(autocadDxf({ header: 44, dims: [DIM_ROWS('ISO-25', 12.5, 0), DIM_ROWS('ISO-25', 13.5, 20, DSTYLE(44))] }), 'm.dxf');
    expect(labels(doc)).toEqual(['12.50', '13,50']);
    expect(doc.dimStyle.decimalSeparator).toBe(',');
    // …and the same stays true after Desk2D saves and reopens it.
    expect(labels(parseDxf(writeDxf(doc), 'm2.dxf'))).toEqual(['12.50', '13,50']);
  });

  it('a drawing without DIMDSEP looks as before', () => {
    const doc = parseDxf(autocadDxf({ dims: [DIM_ROWS('ISO-25', 12.5, 0)] }), 'n.dxf');
    expect(labels(doc)).toEqual(['12.50']);
    expect(doc.dimStyle.decimalSeparator ?? '.').toBe('.');
  });

  it('writes $DIMDSEP, DIMSTYLE 278 and DSTYLE 278, and the dimension block text uses the same separator', () => {
    const doc = commaDoc(true);
    const out = writeDxf(doc);
    expect(headerValue(out, '$DIMDSEP')).toBe('44');
    const styles = dimStyleRecords(out);
    expect(styles.get('ISO-25')?.get(278)).toBe('44');
    expect(styles.get('PUNKTUM')?.has(278)).toBe(false);
    expect(out).toMatch(/1070\s*\n\s*278\s*\n\s*1070\s*\n\s*46/);
    const blockTexts = pairs(out).filter(([c]) => c === 1).map(([, v]) => v);
    expect(blockTexts.some((t) => t.includes('12,50'))).toBe(true);
    expect(blockTexts.some((t) => t.includes('22.50'))).toBe(true);
    expect(blockTexts.some((t) => t.includes('12.50'))).toBe(false);
    // An arc length dimension is saved as plain text: it uses the same comma.
    expect(blockTexts.some((t) => t.includes('15,71'))).toBe(true);
  });

  it('writes $DIMDSEP 46 for a drawing that never chose a separator', () => {
    expect(headerValue(writeDxf(createBlankDocument('Ny')), '$DIMDSEP')).toBe('46');
  });

  it('save, reopen and save again changes nothing', () => {
    const doc = commaDoc();
    const first = writeDxf(doc);
    expect(writeDxf(doc)).toBe(first);
    const back = parseDxf(first, 'rt.dxf');
    expect(labels(back)).toEqual(labels(doc));
    const second = writeDxf(back);
    const third = writeDxf(parseDxf(second, 'rt2.dxf'));
    expect(third).toBe(second);
    expect(headerValue(second, '$DIMDSEP')).toBe('44');
  });
});

describe('DIMDSEP in DWG', () => {
  it('writes the header, every DIMSTYLE and a dimension\'s own separator, and reads them back', async () => {
    const doc = commaDoc();
    const back = (await parseDwg(writeDwgR2000(doc), 'c.dwg')).doc;
    expect(labels(back)).toEqual(labels(doc));
    expect(labels(back)).toContain('12,50');
    expect(labels(back)).toContain('22.50');
    expect(back.dimStyle.decimalSeparator).toBe(',');
    expect(back.dimStyles?.find((s) => s.name === 'PUNKTUM')?.decimalSeparator ?? '.').toBe('.');
  });

  it('save, reopen and save again keeps every dimension text', async () => {
    const doc = commaDoc();
    const once = (await parseDwg(writeDwgR2000(doc), 'a.dwg')).doc;
    const twice = (await parseDwg(writeDwgR2000(once), 'b.dwg')).doc;
    expect(labels(twice)).toEqual(labels(once));
    expect(twice.dimStyle.decimalSeparator).toBe(',');
  });
});

describe('DIMDSEP in the Desk2D project file', () => {
  it('keeps the style\'s and a dimension\'s own separator', () => {
    const doc = commaDoc();
    const back = deserializeProject(serializeProject(doc), 'p');
    expect(labels(back)).toEqual(['12,50', '22.50', '31.25']);
    expect(back.dimStyle.decimalSeparator).toBe(',');
  });
});

/** Comma style ISO-25 with: a plain 12,5, a dimension with its own period, a tolerance and an arc length (written as text). */
function commaDoc(withArc = false): CadDocument {
  const doc = createBlankDocument('Komma');
  doc.dimStyle = { ...doc.dimStyle, name: 'ISO-25', precision: 2, decimalSeparator: ',' };
  doc.dimStyles = [doc.dimStyle, { ...doc.dimStyle, name: 'PUNKTUM', decimalSeparator: '.' }];
  const b = { ...makeBaseProps(doc), type: 'dimension' } as const;
  doc.entities = [
    { ...b, id: 'a', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 12.5, y: 0 }, textPos: { x: 6, y: 5 } },
    { ...b, id: 'v', dimType: 'linear', linearDir: 'horizontal', styleOverrides: { decimalSeparator: '.' },
      p1: { x: 0, y: 20 }, p2: { x: 22.5, y: 20 }, textPos: { x: 11, y: 25 } },
    { ...b, id: 'p', dimType: 'linear', linearDir: 'horizontal', styleName: 'PUNKTUM', p1: { x: 0, y: 40 }, p2: { x: 31.25, y: 40 }, textPos: { x: 15, y: 45 } },
  ] as CadEntity[];
  if (withArc) {
    doc.entities.push({ ...b, id: 'arc', dimType: 'arcLength', p1: { x: 100, y: 0 }, p2: { x: 110, y: 0 }, p3: { x: 100, y: 10 }, textPos: { x: 109, y: 9 } } as CadEntity);
  }
  return doc;
}

describe('DIMDSEP on paper, in tables and next to the command-line comma', () => {
  const commaDoc = () => {
    const doc = parseDxf(autocadDxf({ header: 44, style278: 44, dims: [DIM_ROWS('ISO-25', 12.5, 0)] }), 'komma.dxf');
    // A table keeps the text as typed: DIMDSEP only writes dimension text.
    doc.entities.push({ ...makeBaseProps(doc), id: 'tab', type: 'table', position: { x: 0, y: 60 }, rows: 1, cols: 2,
      colWidths: [40, 40], rowHeights: [10], cells: [['12.5', '3,25']], textHeight: 3 } as CadEntity);
    return doc;
  };

  it('SVG and PDF write the dimension as 12,50 and leave table text as typed', () => {
    const doc = commaDoc();
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('12,50');
    expect(svg).not.toContain('12.50');
    expect(svg).toContain('12.5<');
    expect(svg).toContain('3,25');
    const layout: LayoutConfig = { ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 1, viewports: [], showTitleBlock: false };
    doc.layouts = [layout];
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
    expect(pdf).toContain('(12,50)');
    expect(pdf).not.toContain('(12.50)');
    const table = doc.entities.find((e) => e.type === 'table') as CadEntity & { cells: string[][] };
    expect(table.cells).toEqual([['12.5', '3,25']]);
    // Saved as DXF the table text stays as typed too (a comma in a table is the user's own text).
    const saved = writeDxf(doc);
    expect(saved).toContain('3,25');
    expect(saved).not.toContain('3.25');
  });

  it('the command-line comma and the dimension decimal mark never change each other', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    writeCommandCommaMode('separator', storage);
    // A drawing with a comma does not change how 12,5 typed on the command line is read …
    const comma = commaDoc();
    writeDxf(comma);
    expect(readCommandCommaMode(storage)).toBe('separator');
    expect(withTypedCommaMode('separator', () => parseCommandNumber('12,5')).result).toBeNull();
    expect(withTypedCommaMode('decimal', () => parseCommandNumber('12,5')).result).toBe(12.5);
    // … and the typed comma mode does not change how dimensions are written or saved.
    const period = parseDxf(autocadDxf({ dims: [DIM_ROWS('ISO-25', 12.5, 0)] }), 'punktum.dxf');
    for (const mode of ['separator', 'decimal'] as const) {
      writeCommandCommaMode(mode, storage);
      const { result } = withTypedCommaMode(mode, () => [labels(comma)[0], labels(period)[0], headerValue(writeDxf(comma), '$DIMDSEP'), headerValue(writeDxf(period), '$DIMDSEP')]);
      expect(result).toEqual(['12,50', '12.50', '44', '46']);
      expect(comma.dimStyle.decimalSeparator).toBe(',');
      expect(period.dimStyle.decimalSeparator).toBeUndefined();
    }
  });
});
