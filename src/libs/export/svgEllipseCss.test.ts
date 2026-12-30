import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

function drawing(body: string) {
  return importSvgToCadDocument(`<svg width="120mm" height="80mm" viewBox="0 0 120 80" fill="none" stroke="black">
    ${body}<path d="M10 70H20"/></svg>`);
}

const ellipse = { type: 'ellipse', center: { x: 30, y: 50 }, rx: 10, ry: 5 };
const control = { type: 'line', p1: { x: 10, y: 10 }, p2: { x: 20, y: 10 } };

describe('SVG ellipse geometry properties', () => {
  it('uses unitless lengths from inline styles and classes in local coordinates', () => {
    const result = drawing(`<style>.cut { cx:30; cy:26; rx:14; ry:8 }</style>
      <ellipse cx="22" cy="21" rx="10" ry="5" style="cx:30;cy:26;rx:14;ry:8"/>
      <ellipse class="cut" cx="22" cy="21" rx="10" ry="5" transform="translate(60 0)"/>`);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([
      { type: 'ellipse', center: { x: 30, y: 54 }, rx: 14, ry: 8 },
      { type: 'ellipse', center: { x: 90, y: 54 }, rx: 14, ry: 8 }, control,
    ]);
  });

  it('keeps signed centers and rejects invalid radii before comparing priorities', () => {
    const result = drawing(`<style>.cut { cx:-10; ry:5!important; rx:10 }</style>
      <g transform="translate(40 30)" style="cx:12;cy:13;rx:14;ry:15">
        <ellipse class="cut" cy="8" style="cy:0;rx:-4!important;ry:7;cx:bad"/>
        <ellipse cx="40" rx="10" ry="5"/>
        <ellipse rx="10" ry="5" style="ry:0"/>
      </g>`);
    expect(result.doc.entities).toMatchObject([ellipse, { ...ellipse, center: { x: 80, y: 50 } }, control]);
  });

  it.each([
    ['attributes', '<ellipse cx="30" cy="30" rx="10" ry="5"/>'],
    ['size', '<ellipse cx="30" cy="30" rx="5" ry="2.5" style="rx:10px;ry:5px"/>'],
    ['center', '<ellipse cx="15" cy="20" rx="10" ry="5" style="cx:30px;cy:30px"/>'],
    ['class', '<style>.cut { cx:25%; cy:37.5%; rx:10px; ry:6.25% }</style><ellipse class="cut"/>'],
    ['transform', '<g transform="translate(40 10) scale(2)"><ellipse style="cx:-5px;cy:10px;rx:5px;ry:2.5px"/></g>'],
  ])('resolves %s in the local viewport', (_, body) => {
    const result = drawing(body);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([ellipse, control]);
  });

  it('discards invalid lengths before resolving priority and source order per axis', () => {
    const result = drawing(`<style>
      ellipse { ry:1px } ellipse { ry:5px }
      #part { cx:25%; rx:8px }
      .cut { cx:12px; cy:37.5%; rx:10px !important; ry:-9px !important }
    </style>
    <ellipse id="part" class="cut" rx="1" ry="2" style="rx:7px;ry:bad;cx:30;cy:3foo;r:40px"/>`);
    expect(result.doc.entities).toMatchObject([ellipse, control]);
  });

  it('keeps physical units independent of the import DPI', () => {
    for (const dpi of [72, 96, 192]) {
      const result = importSvgToCadDocument(`<svg width="60mm" height="40mm" fill="none" stroke="black">
        <ellipse style="cx:1in;cy:1cm;rx:10mm;ry:20Q"/></svg>`, 'units', { dpi });
      expect(result.physical).toBe(true);
      expect(result.doc.entities).toMatchObject([{
        type: 'ellipse', center: { x: expect.closeTo(25.4), y: expect.closeTo(30) },
        rx: expect.closeTo(10), ry: expect.closeTo(5),
      }]);
    }
  });

  it('copies a single radius for auto or omitted axes and suppresses zero radii', () => {
    const result = drawing(`<ellipse style="rx:5px"/>
      <ellipse cx="12" rx="9" style="rx:auto;ry:5px"/>
      <ellipse cx="24" rx="9" ry="5" style="rx:initial"/>
      <ellipse rx="9" ry="5" style="rx:0"/><ellipse/>`);
    expect(result.doc.entities).toMatchObject([
      ...[0, 12, 24].map(x => ({ type: 'circle', center: { x, y: 80 }, radius: 5 })), control,
    ]);
  });

  it('does not inherit geometry or apply unrelated radii to circles, ellipses or rectangles', () => {
    const result = drawing(`<style>.round { rx:var(--x); ry:8px; r:2px }</style>
      <g style="cx:2px;cy:3px;rx:15px;ry:6px">
        <circle class="round" cx="60" cy="30" r="1"/>
        <ellipse cx="30" cy="30" rx="10" ry="5" style="r:var(--unused)"/>
        <rect class="round" x="80" y="25" width="20" height="10" style="rx:auto;ry:auto"/>
      </g>`);
    expect(result.doc.entities).toMatchObject([
      { type: 'circle', center: { x: 60, y: 50 }, radius: 2 }, ellipse,
      { type: 'polyline', closed: true, vertices: [{ x: 80, y: 55 }, { x: 100, y: 55 }, { x: 100, y: 45 }, { x: 80, y: 45 }] },
      control,
    ]);
  });

  it('resolves a CSS radius without changing legacy unitless attribute handling', () => {
    const result = importSvgToCadDocument(`<svg width="120" height="80" fill="none" stroke="black">
      <ellipse cx="20" cy="20" rx="4"/><ellipse cx="30" cy="30" style="ry:5px"/></svg>`);
    expect(result.doc.entities).toMatchObject([{ type: 'circle', radius: expect.closeTo(5 * 25.4 / 96) }]);
  });

  it('ignores unrelated geometry rules when the corresponding shapes are absent', () => {
    const result = drawing(`<style>rect:hover { rx:4px } @media (min-width:1px) { rect { ry:3px } }</style>
      <circle cx="30" cy="30" r="5"/>`);
    expect(result.doc.entities).toMatchObject([{ type: 'circle', radius: 5 }, control]);
  });

  it('stops on unresolved winning geometry without silently importing the remaining paths', () => {
    for (const body of [
      '<ellipse rx="10" ry="5" style="rx:calc(1px + 1px)"/>',
      '<style>@media (min-width:1px) { ellipse { cy:5px } }</style><ellipse rx="10" ry="5"/>',
    ]) {
      const result = drawing(body);
      expect(result.doc.entities).toEqual([]);
      expect(result.warnings).toHaveLength(1);
    }
    const good = drawing(`<style>ellipse { rx:var(--x) }</style>
      <ellipse cx="30" cy="30" ry="5" style="rx:10px"/>`);
    expect(good.doc.entities).toMatchObject([ellipse, control]);
  });
});
