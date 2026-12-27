import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument, inspectSvgSize } from './svgImporter';

const css = 'style="width:200mm;height:100mm"';
const attrs = 'width="200mm" height="100mm"';
const line = '<line stroke="black" x1="10" x2="90" y1="10" y2="10"/>';
const page = (size: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" ${size}>${line}</svg>`;

function endpoints(doc: CadDocument) {
  expect(doc.settings.units).toBe('mm');
  expect(doc.entities).toHaveLength(1);
  const [entity] = doc.entities;
  if (entity.type !== 'line') throw new Error('Expected one line');
  return [entity.p1.x, entity.p1.y, entity.p2.x, entity.p2.y];
}

function rawDxfLine(dxf: string) {
  const pairs = dxf.trim().split(/\r?\n/).map(s => s.trim());
  const start = pairs.indexOf('LINE');
  expect(start).toBeGreaterThan(0);
  const codes = new Map<string, number>();
  for (let i = start + 1; i < pairs.length && pairs[i] !== '0'; i += 2) {
    codes.set(pairs[i], Number(pairs[i + 1]));
  }
  return ['10', '20', '11', '21'].map(code => codes.get(code)!);
}

describe('SVG root page size', () => {
  it.each([['widthback', css], ['widthAttrback', attrs]])('%s matches the 160 mm reference', (_, size) => {
    const result = importSvgToCadDocument(page(size), 'sheet', { targetUnits: 'mm' });
    const f2d = serializeProject(result.doc);
    const dxf = writeDxf(result.doc);
    const stages = {
      imported: endpoints(result.doc),
      rawF2d: endpoints(JSON.parse(f2d).document),
      reopenedF2d: endpoints(deserializeProject(f2d)),
      rawDxf: rawDxfLine(dxf),
      reopenedDxf: endpoints(parseDxf(dxf)),
    };
    for (const [stage, coords] of Object.entries(stages)) {
      expect.soft(coords[2] - coords[0], stage).toBeCloseTo(160, 6);
      expect.soft(coords, stage).toEqual([20, 80, 180, 80]);
    }
    expect.soft(result.physical).toBe(true);
    expect.soft(inspectSvgSize(page(size))).toMatchObject({ widthMm: 200, heightMm: 100, physical: true });
  });

  it.each([
    'width="1mm" height="2mm" ' + css,
    'width="200mm" height="2mm" style="height:100mm"',
    'style="width:20cm"',
    'style="height:400Q"',
    'style="WIDTH: 1mm; width: 2e2MM ! Important; width:10mm; height:100mm"',
    'style="width:1mm!important; width:200mm!important; height:100mm; height:-1mm"',
    'style="width:200mm; width:bad; /* height:1px; */ height:100mm"',
    attrs + ' style="width:1 mm; height:2; width:1e999mm; height:broken!important"',
    attrs + ' style="font-family:\'a; width:1mm; b\'; --x:url(a;height:2mm;)"',
  ])('resolves each dimension separately for %s', size => {
    const svg = page(size);
    const info = inspectSvgSize(svg);
    expect(info.physical).toBe(true);
    expect(info.widthMm).toBeCloseTo(200, 8);
    expect(info.heightMm).toBeCloseTo(100, 8);
    expect(endpoints(importSvgToCadDocument(svg).doc)).toEqual([20, 80, 180, 80].map(n => expect.closeTo(n, 8)));
  });

  it.each([72, 96, 300])('uses physical lengths independently of %i dpi', dpi => {
    for (const width of ['50.8mm', '5.08cm', '2in', '144pt', '12pc', '203.2q']) {
      const svg = page(`style="width:${width};height:1in"`);
      const result = importSvgToCadDocument(svg, 'physical', { dpi });
      expect(inspectSvgSize(svg, dpi).widthMm).toBeCloseTo(50.8, 8);
      expect(result.physical).toBe(true);
      expect(result.sizeMm.width).toBeCloseTo(40.64, 8);
    }
  });

  it.each([72, 96, 300])('keeps unresolved pages and pixels dependent on %i dpi', dpi => {
    for (const [size, pixels] of [
      ['', 100], ['style="width:bad;height:-2mm"', 100],
      [attrs + ' style="width:100%;height:auto"', 100],
      [attrs + ' style="width:200px;height:100px"', 200],
    ] as const) {
      const svg = page(size);
      const result = importSvgToCadDocument(svg, 'pixels', { dpi });
      expect(inspectSvgSize(svg, dpi).widthMm).toBeCloseTo(pixels * 25.4 / dpi, 8);
      expect(result.physical).toBe(false);
      expect(result.sizeMm.width).toBeCloseTo(0.8 * pixels * 25.4 / dpi, 8);
    }
  });

  it.each([
    ['xMidYMid meet', [70, 80, 230, 80]],
    ['xMaxYMax slice', [30, 120, 270, 120]],
    ['none', [30, 80, 270, 80]],
  ] as const)('uses the existing %s alignment', (align, expected) => {
    const svg = page(`style="width:300mm;height:100mm" preserveAspectRatio="${align}"`);
    expect(endpoints(importSvgToCadDocument(svg).doc)).toEqual(expected);
  });

  it('respects manual width, scale and scale factor', () => {
    const svg = page(css);
    expect(importSvgToCadDocument(svg, 'manual', { widthMm: 70 }).sizeMm.width).toBeCloseTo(70);
    expect(importSvgToCadDocument(svg, 'manual', { scale: 3 }).sizeMm.width).toBeCloseTo(240);
    expect(importSvgToCadDocument(svg, 'manual', { scaleFactor: 0.5 }).sizeMm.width).toBeCloseTo(80);
  });

  it('keeps the physical axis fixed when only the other axis depends on dpi', () => {
    const svg = page('width="1mm" height="96px" style="width:200mm" preserveAspectRatio="none"');
    for (const dpi of [72, 300]) {
      const info = inspectSvgSize(svg, dpi);
      expect(info.physical).toBe(false);
      expect(info.widthMm).toBeCloseTo(200, 8);
      expect(info.heightMm).toBeCloseTo(96 * 25.4 / dpi, 8);
      expect(importSvgToCadDocument(svg, 'mixed', { dpi }).sizeMm.width).toBeCloseTo(160, 8);
    }
  });

  it('does not rescale user units without a viewBox', () => {
    const svg = `<svg ${css}>${line}</svg>`;
    expect(importSvgToCadDocument(svg).sizeMm.width).toBeCloseTo(80 * 25.4 / 96, 8);
  });
});
