import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

function drawing(body: string) {
  return importSvgToCadDocument(`<svg width="160mm" height="80mm" viewBox="0 0 160 80" fill="none" stroke="black">
    ${body}<path d="M10 70H20"/></svg>`);
}

const circle = (x: number, y: number, radius: number) => ({ type: 'circle', center: { x, y }, radius });
const control = { type: 'line', p1: { x: 10, y: 10 }, p2: { x: 20, y: 10 } };

describe('SVG circle geometry properties', () => {
  it('uses unitless lengths from inline styles and classes in local coordinates', () => {
    const result = drawing(`<style>.hole { cx:30; cy:26; r:9 }</style>
      <circle cx="22" cy="21" r="5" style="cx:30;cy:26;r:9"/>
      <circle class="hole" cx="22" cy="21" r="5" transform="translate(60 0)" style="r:-2!important"/>`);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([circle(30, 54, 9), circle(90, 54, 9), control]);
  });

  it.each([
    ['attributes', 'r="2"', 'cx="30"', 'cy="10"'],
    ['radius', 'r="1" style="r:2px"', 'cx="30"', 'cy="10"'],
    ['horizontal center', 'r="2"', 'cx="20" style="cx:30px"', 'cy="10"'],
    ['vertical center', 'r="2"', 'cx="30"', 'cy="4" style="cy:50%"'],
  ])('resolves %s in symbol coordinates before scaling each instance', (_, r, cx, cy) => {
    const result = drawing(`<defs><symbol id="pair" viewBox="0 0 40 20">
      <circle cx="10" ${cy} ${r}/><circle ${cx} ${cy} ${r}/></symbol></defs>
      <use href="#pair" x="10" y="10" width="40" height="20"/>
      <use href="#pair" x="60" width="80" height="40"/>`);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([
      circle(20, 60, 2), circle(40, 60, 2), circle(80, 60, 4), circle(120, 60, 4), control,
    ]);
  });

  it('cascades each length separately and ignores invalid overrides before comparing priorities', () => {
    const result = drawing(`<style>
      #hole { cx:25%; cy: 12px !important; r: 3px }
      .hole { cx:10px; cy:30px !important; r: -1px !important }
      circle { r:1px } circle { r:2px }
    </style>
    <circle id="hole" class="hole" cx="1" cy="2" r="1" style="cy:5px;cx:2; r:4px!important;r:6px;r:bad!important"/>
    <circle style="cx:50%;cy:25%"/>
    <circle cx="15" cy="18" r="5" style="r:0"/>`);
    expect(result.doc.entities).toMatchObject([circle(2, 68, 4), circle(80, 60, 2), control]);
  });

  it('uses the normalized diagonal for percentages and the local font for em', () => {
    const result = drawing('<circle font-size="10" style="cx:2em;cy:25%;r:5%"/>');
    expect(result.doc.entities).toMatchObject([
      { center: { x: 20, y: 60 }, radius: expect.closeTo(Math.sqrt(40)) }, control,
    ]);
  });

  it('uses the same physical lengths as attributes and preserves the page scale', () => {
    for (const dpi of [72, 96, 192]) {
      const result = importSvgToCadDocument(`<svg width="50mm" height="30mm" stroke="black" fill="none">
        <circle style="cx:1in;cy:1cm;r:2mm"/></svg>`, 'units', { dpi });
      expect(result.physical).toBe(true);
      expect(result.doc.entities).toMatchObject([
        { center: { x: expect.closeTo(25.4), y: expect.closeTo(20) }, radius: expect.closeTo(2) },
      ]);
    }
  });

  it('applies signed centers and resets before transforming the geometry', () => {
    const result = drawing(`<circle cx="10" cy="8" r="3" transform="translate(30 20)"
      style="cx:-5px;cy:unset;r:1px;r:2px;r:-3px"/>`);
    expect(result.doc.entities).toMatchObject([circle(25, 60, 2), control]);
  });

  it('stops on unresolved winning lengths without blocking unrelated rules or overrides', () => {
    const bad = drawing('<circle cx="20" cy="20" r="1" style="r:var(--hole)"/>');
    expect(bad.doc.entities).toEqual([]);
    expect(bad.warnings).toHaveLength(1);
    const good = drawing(`<style>circle { r:calc(1px + 1px) } .other { cy:1rem }</style>
      <circle cx="20" cy="20" style="r:2px"/><g class="other"/>`);
    expect(good.doc.entities).toMatchObject([circle(20, 60, 2), control]);
    expect(drawing('<style>ellipse:hover { cx:10px }</style>').doc.entities).toMatchObject([control]);
  });

  it('does not inherit geometry from a group or apply the circle radius to ellipses', () => {
    const result = drawing(`<g style="r:12px;cx:1px;cy:1px"><circle cx="20" cy="20" r="2"/></g>
      <ellipse cx="70" cy="25" rx="8" ry="3" style="cx:20px;cy:5px;r:10px"/>`);
    expect(result.doc.entities).toMatchObject([
      circle(20, 60, 2), { type: 'ellipse', center: { x: 20, y: 75 }, rx: 8, ry: 3 }, control,
    ]);
  });
});
