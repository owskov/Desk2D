import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument, type SvgImportOptions } from './svgImporter';

const line = '<line stroke="#000" stroke-width="1" x1="-15" x2="75" y1="25" y2="25"/>';
const nested = (content = line, overflow = 'hidden') =>
  `<svg x="20" width="60" height="50" overflow="${overflow}">${content}</svg>`;
const read = (body: string, options?: SvgImportOptions) => importSvgToCadDocument(
  `<svg width="100mm" height="50mm" viewBox="0 0 100 50">${body}</svg>`, 'viewport', options,
);
const segment = (x1: number, x2: number, y = 25) => ({ type: 'line', p1: { x: x1, y }, p2: { x: x2, y } });

describe('nested SVG viewport clipping', () => {
  it.each([['hidden', 20, 80], ['visible', 5, 95]] as const)(
    'preserves one exact segment through F2D and DXF for overflow=%s', (overflow, start, end) => {
      const result = read(nested(line, overflow));
      const expected = [segment(start, end)];
      expect(result.doc.entities).toMatchObject(expected);
      expect(result.sizeMm).toEqual({ width: end - start, height: 0 });
      expect(result.warnings).toEqual([]);
      expect(result.skipped.clipPaths).toBe(0);
      const f2d = serializeProject(result.doc);
      expect(JSON.parse(f2d).document.entities).toMatchObject(expected);
      expect(deserializeProject(f2d).entities).toMatchObject(expected);
      expect(parseDxf(writeDxf(result.doc)).entities).toMatchObject(expected);
    },
  );

  it('keeps strokes on every edge and drops point contacts and outside geometry', () => {
    const body = `<g stroke="black" fill="none">
      <path d="M-5 0H65 M-5 50H65 M0 -5V55 M60 -5V55"/>
      <path d="M-1 0V50 M-5 -5L0 0 M65 25H75 M0 51H60"/>
    </g>`;
    expect(read(nested(body)).doc.entities).toMatchObject([
      segment(20, 80, 50), segment(20, 80, 0),
      { p1: { x: 20, y: 50 }, p2: { x: 20, y: 0 } },
      { p1: { x: 80, y: 50 }, p2: { x: 80, y: 0 } },
    ]);
    const empty = read(nested(line.replaceAll('"25"', '"51"')));
    expect(empty.doc.entities).toEqual([]);
    expect(empty.sizeMm).toEqual({ width: 0, height: 0 });
  });

  it('intersects viewports before the inner viewBox transform and leaves siblings alone', () => {
    const child = `<svg x="10" width="100%" height="100%" viewBox="-20 0 30 25" overflow="hidden">
      <path stroke="red" d="M-40 12.5H30"/></svg>`;
    expect(read(nested(child) + line).doc.entities).toMatchObject([segment(30, 80), segment(-15, 75)]);
    expect(read(nested(nested(line, 'visible'))).doc.entities).toMatchObject([segment(25, 80)]);
  });

  it('clips in the rotated viewport, independently of the child transform', () => {
    const body = `<g transform="translate(40 0)"><svg width="40" height="20" overflow="hidden" transform="rotate(45)">
      <path transform="translate(0 10)" stroke="blue" d="M-20 0H60"/></svg></g>`;
    const q = Math.SQRT1_2;
    expect(read(body).doc.entities).toMatchObject([{
      p1: { x: expect.closeTo(40 - 10 * q, 8), y: expect.closeTo(50 - 10 * q, 8) },
      p2: { x: expect.closeTo(40 + 30 * q, 8), y: expect.closeTo(50 - 50 * q, 8) },
    }]);
  });

  it('measures only surviving geometry for width overrides, including outline import', () => {
    expect(read(nested(), { widthMm: 120, outlinesOnly: true }).doc.entities).toMatchObject([segment(40, 160, 50)]);
    expect(read(nested(), { scaleFactor: 0.5 }).doc.entities).toMatchObject([segment(10, 40, 12.5)]);
  });

  it('uses the instance width for referenced SVGs, including unitless files', () => {
    const body = `<defs><svg id="part" width="70" height="50" overflow="hidden">${line}</svg></defs>
      <use href="#part" x="20" width="60"/>`;
    expect(read(body).doc.entities).toMatchObject([segment(20, 80)]);
    const unitless = importSvgToCadDocument(`<svg viewBox="0 0 100 50">${body}</svg>`, 'use', { scale: 1 });
    expect(unitless.doc.entities).toMatchObject([segment(20, 80)]);
  });

  it('keeps mirrored direction and applies the viewport outside viewBox scaling', () => {
    const body = `<svg transform="translate(80 0) scale(-1 1)" width="60" height="50"
      overflow="hidden" viewBox="0 0 30 50">${line.replace('x1="-15"', 'x1="-25"')}</svg>`;
    expect(read(body).doc.entities).toMatchObject([segment(80, 20)]);
  });

  it('respects additional path clipping, counts unsupported masks and excludes outside text', () => {
    const r = read(`<defs><clipPath id="end"><rect width="68" height="50"/></clipPath></defs>
      <g clip-path="url(#end)">${nested(line.replace('<line', '<line mask="url(#missing)"'))}</g>
      ${nested('<text x="90" y="25">outside</text><text x="10" y="25" font-size="5">ok</text>')}`);
    expect(r.doc.entities).toMatchObject([segment(20, 68), { type: 'text', text: 'ok' }]);
    expect(r.textCount).toBe(1);
    expect(r.skipped).toMatchObject({ masks: 1, clipPaths: 0 });
  });

  it('ignores a collapsed or disjoint viewport without affecting later strokes', () => {
    const disjoint = nested(nested().replace('x="20"', 'x="90"'));
    expect(read(nested().replace('width="60"', 'width="0"') + disjoint + line).doc.entities)
      .toMatchObject([segment(-15, 75)]);
  });

  it('preserves contained curves and clips fills without adding a stroke on the cut', () => {
    const r = read(nested(`<circle cx="10" cy="10" r="5" stroke="red" fill="none"/>
      <rect x="-5" y="20" width="70" height="10" fill="blue"/>
      <rect x="61" width="3" height="2" fill="green"/>`));
    expect(r.doc.entities).toMatchObject([{ type: 'circle', radius: 5 }, { type: 'hatch' }]);
    expect(r.fillCount).toBe(1);
    expect(r.sizeMm.width).toBe(60);
  });
});
