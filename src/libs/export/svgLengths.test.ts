import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

describe('SVG lengths', () => {
  it.each(['120', '100%'])('measures the last three quarters of a 304.8 mm page (x2=%s)', (end) => {
    const svg = `<svg width="304.8mm" height="25.4mm" viewBox="0 0 120 10">
      <line x1="25%" x2="${end}" stroke="black"/>
    </svg>`;
    const result = importSvgToCadDocument(svg);
    expect(result.entityCount).toBe(1);
    expect(result.sizeMm.width).toBeCloseTo(228.6, 9);
    expect(result.doc.entities[0]).toMatchObject({ p1: { x: expect.closeTo(76.2) }, p2: { x: expect.closeTo(304.8) } });
  });
});

const read = (content: string, page = 'viewBox="0 0 200 100"') =>
  importSvgToCadDocument(`<svg ${page}>${content}</svg>`, 'lengths', { scale: 1 });

describe('SVG local units', () => {
  it('derives the missing page height from the viewBox when only width is given', () => {
    const r = importSvgToCadDocument('<svg width="200mm" viewBox="0 0 100 50"><line stroke="black" x2="50%" y2="50%"/></svg>');
    expect(r.doc.entities[0]).toMatchObject({ p1: { x: 0, y: 100 }, p2: { x: 100, y: 50 } });
  });

  it('keeps the previous placement of unitless files, including unscaled nested viewBoxes and text offsets', () => {
    const r = read(`<svg viewBox="0 0 40 20"><line stroke="black" x2="30" y2="10"/></svg>
      <text x="12" y="13" dx="2" dy="4">A<tspan dx="5">B</tspan><tspan x="12" dx="4" dy="10">C</tspan></text>`);
    expect(r.doc.entities).toMatchObject([
      { p2: { x: 30, y: 90 } },
      { text: 'AB', position: { x: 12, y: 87 } },
      { text: 'C', position: { x: 12, y: 77 } },
    ]);
  });

  it.each(['25.4mm', '2.54cm', '1in', '72pt', '6pc', '96px', '6em', '12ex'])('converts %s before the page scale, independently of dpi', (value) => {
    const svg = `<svg width="100mm" viewBox="0 0 200 100"><line stroke="black" x2="${value}"/></svg>`;
    expect(importSvgToCadDocument(svg, 'units', { dpi: 72 }).sizeMm.width).toBeCloseTo(48, 9);
  });

  it('uses the file dimensions without a viewBox and allows signed percentages', () => {
    const r = read('<line stroke="black" x1="-25%" x2="75%" y1="50%"/>', 'width="1in" height="80px"');
    expect(r.doc.entities[0]).toMatchObject({ p1: { x: -24, y: 40 }, p2: { x: 72, y: 80 } });
  });

  it('resolves radii and inherited stroke width on a non-square viewport', () => {
    const r = read(`<g style="fill:none;stroke:black;stroke-width:2%">
      <circle cx="25%" cy="75%" r="10%"/><ellipse cx="50%" rx="10%" ry="5%"/>
      <rect x="10%" y="20%" width="50%" height="40%" rx="5%" ry="10%"/></g>`);
    const diagonal = Math.hypot(200, 100) / Math.SQRT2;
    expect(r.doc.entities[0]).toMatchObject({ center: { x: 50, y: 25 }, radius: expect.closeTo(diagonal / 10), lineweight: expect.closeTo(diagonal / 50) });
    expect(r.doc.entities[1]).toMatchObject({ center: { x: 100, y: 100 }, rx: 20, ry: 5 });
    const rect = r.doc.entities[2];
    expect(rect.type === 'polyline' && rect.vertices[0]).toMatchObject({ x: 30, y: 80 });
  });

  it('resolves nested viewports and symbol instances in their own coordinate systems', () => {
    const r = read(`<defs><symbol id="s" viewBox="0 0 10 5"><line stroke="black" x1="20%" x2="100%" y2="100%"/></symbol></defs>
      <svg x="10%" y="20%" width="50%" height="50%" viewBox="0 0 40 20">
        <use href="#s" x="25%" width="50%" height="50%"/>
      </svg>
      <svg width="25%" height="30%"><line stroke="black" x2="100%" y2="100%"/></svg>`);
    expect(r.doc.entities[0]).toMatchObject({ p1: { x: 55, y: 80 }, p2: { x: 95, y: 55 } });
    expect(r.doc.entities[1]).toMatchObject({ p2: { x: 50, y: 70 } });
  });

  it('inherits computed em sizes and positions text and tspan lines', () => {
    const r = read(`<g font-size="20"><text x="10%" y="10%" font-size="50%" dx="1em">A<tspan x="20%" y="50%" font-size="2em" dy="1ex">B</tspan></text></g>`);
    expect(r.doc.entities[0]).toMatchObject({ position: { x: 30, y: 90 } });
    expect(r.doc.entities[1]).toMatchObject({ position: { x: 40, y: 40 } });
  });

  it('reports unreadable lengths without inventing geometry or counting omitted values', () => {
    const r = read(`<line stroke="black" x2="calc(50% - 2px)"/><circle cx="wrong" r="10"/><rect width="4bad" height="2"/>
      <image x="5%" width="10%" height="30%"/><image width="bad"/><text><tspan y="bad">bad</tspan></text>
      <line stroke="black" x2="1"/><rect width="2" height="1" rx="auto"/>`);
    expect(r.skipped).toMatchObject({ invalidLengths: 5, images: 2 });
    expect(r.entityCount).toBe(2);
    expect(read('<line stroke="black" x2="50%"/>', '').entityCount).toBe(0);
  });

  it('keeps valid spans around an invalid position and uses the font of the current element', () => {
    const r = read(`<text x="1em">A<tspan x="oops">B</tspan><tspan x="20%">C</tspan></text>
      <line font-size="8" stroke="black" stroke-width=".25em" x2="50%"/>`, 'width="10em" height="4em" font-size="20"');
    expect(r.skipped.invalidLengths).toBe(1);
    expect(r.doc.entities).toMatchObject([
      { text: 'A', position: { x: 20 } }, { text: 'C', position: { x: 40 } }, { lineweight: 2, p2: { x: 100 } },
    ]);
  });

  it('does not silently invent a scale for an unreadable page size', () => {
    const r = read('<line stroke="black" x2="50%"/>', 'width="calc(10px + 3px)" viewBox="0 0 200 100"');
    expect(r.entityCount).toBe(0);
    expect(r.skipped.invalidLengths).toBe(1);
  });
});

it('keeps filled dimensions, layers and the following stroke after an invalid length', () => {
  const result = importSvgToCadDocument(`<svg width="200mm" height="100mm" viewBox="0 0 200 100">
    <g data-layer="Stock" fill="#3366aa">
      <rect x="bad" width="40" height="20"/>
      <rect x="25%" y="10%" width="50%" height="1in"/>
      <line x2="100%" stroke="red"/>
    </g>
  </svg>`);
  expect(result.skipped.invalidLengths).toBe(1);
  expect(result.doc.entities).toMatchObject([
    { type: 'hatch', layer: 'Stock', color: '#3366aa' },
    { type: 'line', layer: 'Stock', p2: { x: 200 } },
  ]);
  const plate = result.doc.entities[0];
  if (plate.type !== 'hatch') throw new Error('Expected the solid area');
  const xs = plate.loops[0].map(p => p.x), ys = plate.loops[0].map(p => p.y);
  expect([Math.min(...xs), Math.max(...xs), Math.max(...ys) - Math.min(...ys)]).toEqual([50, 150, 96]);
});
