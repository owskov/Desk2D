import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const stroke = '<path d="M-20 20H80"/>';
const symbol = (attrs = 'overflow="hidden"', content = stroke) =>
  `<defs><symbol id="part" viewBox="0 0 60 40" ${attrs}>${content}</symbol></defs>`;
const use = '<use href="#part" x="30" y="10" width="60" height="40"/>';
const read = (body: string, unitless = false) => importSvgToCadDocument(
  `<svg ${unitless ? '' : 'width="120mm" height="60mm"'} viewBox="0 0 120 60" fill="none" stroke="black">${body}</svg>`,
  'symbol', unitless ? { scale: 1 } : {},
);
const line = (x1: number, x2: number, y = 30) => ({ type: 'line', p1: { x: x1, y }, p2: { x: x2, y } });

describe('SVG symbol instance clipping', () => {
  it.each([
    ['overflow="hidden"', 30, 90],
    ['overflow="visible"', 10, 110],
    ['overflow="visible" style="overflow: hidden"', 30, 90],
    ['overflow="hidden" style="overflow: visible"', 10, 110],
  ] as const)('measures and saves only the visible stroke for %s', (attrs, left, right) => {
    for (const unitless of [false, true]) {
      const { doc, sizeMm } = read(symbol(attrs) + use, unitless);
      const expected = [line(left, right)];
      expect(doc.entities).toMatchObject(expected);
      expect(sizeMm).toEqual({ width: right - left, height: 0 });
      const f2d = serializeProject(doc);
      expect(JSON.parse(f2d).document.entities).toMatchObject(expected);
      expect(deserializeProject(f2d).entities).toMatchObject(expected);
      expect(parseDxf(writeDxf(doc)).entities).toMatchObject(expected);
    }
  });

  it('clips each copy to its own frame before viewBox alignment and leaves siblings alone', () => {
    const wide = '<use xlink:href="#part" x="10" y="10" width="80" height="40"/>';
    const small = '<use href="#part" x="80" width="30" height="20"/>';
    expect(read(symbol('width="10" height="12" overflow="hidden"') + wide + small + stroke).doc.entities)
      .toMatchObject([line(10, 90), line(80, 110, 50), line(-20, 80, 40)]);
  });

  it('intersects the transformed instance with an ancestor and drops fully hidden lines', () => {
    const frame = '<svg width="70" height="60" overflow="hidden">';
    const mirrored = use.replace('<use', '<use transform="translate(120 0) scale(-1 1)"');
    const paths = '<path d="M-20 20H80 M-20 30H-10 M70 20H80 M10 41H40"/>';
    expect(read(symbol(undefined, paths) + frame + mirrored + '</svg>').doc.entities)
      .toMatchObject([line(70, 30)]);
  });

  it('respects the instance height without a viewBox and suppresses a zero-width copy', () => {
    const part = '<symbol id="part" overflow="hidden"><path d="M20 -5V45"/></symbol>';
    const copies = use.replace('width="60"', 'width="0"') + use;
    for (const unitless of [false, true]) {
      expect(read(part + copies, unitless).doc.entities)
        .toMatchObject([{ type: 'line', p1: { x: 50, y: 50 }, p2: { x: 50, y: 10 } }]);
    }
  });
});
