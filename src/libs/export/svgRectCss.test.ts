import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

function drawing(body: string) {
  return importSvgToCadDocument(`<svg width="120mm" height="80mm" viewBox="0 0 120 80" fill="none" stroke="black">
    ${body}<path d="M10 70H20"/></svg>`);
}

const control = { type: 'line', p1: { x: 10, y: 10 }, p2: { x: 20, y: 10 } };
// The SVG top edge at y=25 maps to 55 mm on an 80 mm high drawing.
const rectangle = {
  type: 'polyline', closed: true,
  vertices: [{ x: 80, y: 55 }, { x: 100, y: 55 }, { x: 100, y: 45 }, { x: 80, y: 45 }],
};

describe('SVG rectangle geometry properties', () => {
  it.each([
    ['direct', 'rx="4" ry="4"'],
    ['inline', 'style="rx:4px;ry:4px"'],
    ['horizontal alone', 'style="rx:4"'],
    ['vertical alone', 'style="ry:5%"'],
    ['reset', 'rx="2" ry="4" style="rx:auto"'],
    ['cascade', 'class="part" rx="1" ry="2" style="rx:3px;ry:4px;ry:-1px!important"'],
  ])('keeps four R4 quarter arcs and the control line with %s radii', (_, attrs) => {
    const result = drawing(`<style>.part { rx:4px!important; ry:1px }</style>
      <rect x="80" y="25" width="20" height="10" ${attrs}/>`);
    const bulge = expect.closeTo(-Math.tan(Math.PI / 8), 10);
    expect(result.doc.entities).toMatchObject([{
      type: 'polyline', closed: true,
      vertices: [
        { x: 84, y: 55 }, { x: 96, y: 55, bulge }, { x: 100, y: 51 }, { x: 100, y: 49, bulge },
        { x: 96, y: 45 }, { x: 84, y: 45, bulge }, { x: 80, y: 49 }, { x: 80, y: 51, bulge },
      ],
    }, control]);
  });

  it('resolves unequal axes and clamps them like presentation attributes', () => {
    const rect = '<rect width="20" height="10"';
    const reference = drawing(`${rect} rx="8" ry="5"/>`).doc.entities[0];
    const styled = drawing(`<style>rect { ry:12px }</style>${rect} rx="8"/>`).doc.entities[0];
    expect(styled).toMatchObject({ ...reference, id: expect.any(String) });
  });

  it('keeps CSS zero distinct from auto on a unitless page', () => {
    const result = importSvgToCadDocument(`<svg width="120" height="80" stroke="black" fill="none">
      <rect width="20" height="10" rx="4" ry="4" style="ry:0"/></svg>`);
    expect(result.doc.entities).toMatchObject([{ type: 'polyline', vertices: [{}, {}, {}, {}] }]);
  });

  it('does not drop a white rounded rectangle as a page background', () => {
    const result = drawing('<rect width="120" height="80" fill="white" stroke="none" style="rx:4px"/>');
    expect(result.doc.entities).toMatchObject([{ type: 'hatch' }, control]);
  });

  it.each([
    ['attributes', '<rect x="80" y="25" width="20" height="10"/>'],
    ['inline size', '<rect x="80" y="25" width="10" height="5" style="width:20px;height:10px"/>'],
    ['inline position', '<rect x="60" y="15" width="20" height="10" style="x:80px;y:25px"/>'],
    ['class alone', '<style>.cut{x:80px;y:25px;width:20px;height:10px}</style><rect class="cut"/>'],
    ['points and percentages', '<rect style="x:60pt;y:31.25%;width:15pt;height:12.5%"/>'],
    ['local coordinates', '<rect transform="translate(60 15) scale(2)" style="x:10px;y:5px;width:10px;height:5px"/>'],
    ['signed offsets', '<rect transform="translate(90 30)" style="x:-10px;y:-5px;width:20px;height:10px"/>'],
    ['invalid overrides', '<rect x="80" y="25" width="20" height="10" style="x:bad;y:bad;width:-10px;height:-5px"/>'],
  ])('imports a 20 by 10 mm rectangle at (80, 45) from %s', (_, svg) => {
    const result = drawing(svg);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([rectangle, control]);
  });

  it.each([
    ['x:12', 12, 8, 32, 18],
    ['y:15', 6, 15, 26, 25],
    ['width:30', 6, 8, 36, 18],
    ['height:5', 6, 8, 26, 13],
    ['x:12;y:bad;width:-10px;height:5', 12, 8, 32, 13],
  ] as const)('resolves unitless inline and stylesheet values for %s', (css, left, top, right, bottom) => {
    const attrs = 'x="6" y="8" width="20" height="10"';
    const box = (r: number, b: number) => ({
      type: 'polyline', closed: true,
      vertices: [
        { x: left, y: 80 - top }, { x: r, y: 80 - top },
        { x: r, y: 80 - b }, { x: left, y: 80 - b },
      ],
    });
    const inline = drawing(`<rect ${attrs} style="${css}"/>`);
    const sheet = drawing(`<style>.cut { ${css} }</style><rect class="cut" ${attrs}/>`);
    expect(inline.doc.entities).toMatchObject([box(right, bottom), control]);
    // Stylesheet sizes require a unit unless zero. Positions still move.
    expect(sheet.doc.entities).toMatchObject([box(left + 20, top + 10), control]);
  });

  it('discards invalid class sizes before comparing importance and accepts unitless zero', () => {
    const result = drawing(`<style>
      .cut { x:80; y:25; width:20px; height:10px; width:30!important; height:5!important }
      .empty { width:0 }
    </style>
    <rect class="cut"/><rect class="empty" width="10" height="8"/>`);
    expect(result.doc.entities).toMatchObject([rectangle, control]);
  });

  it('uses the styled rectangle to locate the group transform origin', () => {
    const result = drawing(`<g style="transform-box:fill-box;transform-origin:center;transform:scale(2)">
      <rect x="10" y="5" width="1" height="2" style="x:85px;y:27.5px;width:10px;height:5px"/>
    </g>`);
    expect(result.doc.entities).toMatchObject([rectangle, control]);
  });

  it('checks for a white page background using the winning CSS geometry', () => {
    const result = drawing(`<rect fill="white" stroke="none" width="120" height="80"
      style="x:80px;y:25px;width:20px;height:10px"/>`);
    expect(result.doc.entities).toMatchObject([{ type: 'hatch', loops: [rectangle.vertices] }, control]);
  });

  it('keeps physical units independent of the import DPI', () => {
    for (const dpi of [72, 96, 192]) {
      const result = importSvgToCadDocument(`<svg width="120mm" height="80mm" fill="none" stroke="black">
        <rect style="x:8cm;y:25mm;width:80Q;height:1cm"/></svg>`, 'units', { dpi });
      expect(result.physical).toBe(true);
      expect(result.doc.entities).toMatchObject([{
        type: 'polyline', closed: true,
        vertices: rectangle.vertices.map(({ x, y }) => ({ x: expect.closeTo(x), y: expect.closeTo(y) })),
      }]);
    }
  });

  it('resolves each property independently after discarding invalid declarations', () => {
    const result = drawing(`<style>
      rect { width:3px; height:7px }
      #cut { x:80px !important; width:20px }
      .part { width:5px; y:25px !important; height:4px }
    </style>
    <rect id="cut" class="part" x="30" y="12"
      style="x:12px;width:-10px!important;height:10px!important;height:8px"/>`);
    expect(result.doc.entities).toMatchObject([rectangle, control]);
  });

  it('defaults omitted coordinates to zero and skips missing, auto or zero sizes', () => {
    const result = drawing(`<rect transform="translate(80 25)" style="width:20px;height:10px"/>
      <rect width="8"/><rect height="8" width="3" style="width:auto"/>
      <rect width="5" height="7" style="height:0"/>`);
    expect(result.doc.entities).toMatchObject([rectangle, control]);
  });

  it('keeps rectangle and circle properties separate and does not inherit geometry', () => {
    const result = drawing(`<style>.part { x:80px; y:25px; width:20px; height:10px; cx:30px; cy:30px; r:5px }</style>
      <g class="part"><rect width="8"/></g>
      <rect class="part"/><circle class="part" cx="1" cy="2" r="3"/>`);
    expect(result.doc.entities).toMatchObject([
      rectangle, { type: 'circle', center: { x: 30, y: 50 }, radius: 5 }, control,
    ]);
  });

  it('stops only for an unresolved winning length on a rectangle', () => {
    for (const body of [
      '<rect width="8" height="9" style="width:var(--size)"/>',
      '<rect width="8" height="9" style="height:fit-content"/>',
      '<rect width="8" height="9" style="rx:var(--radius)"/>',
      '<style>@media (min-width:1px) { rect { ry:4px } }</style><rect width="8" height="9"/>',
      '<style>@media (min-width:1px) { rect { x:5px } }</style><rect width="8" height="9"/>',
    ]) {
      const bad = drawing(body);
      expect(bad.doc.entities).toEqual([]);
      expect(bad.warnings).toHaveLength(1);
    }
    const good = drawing(`<style>.part { width:var(--size) }</style>
      <rect class="part" x="80" y="25" height="10" style="width:20px"/>
      <circle class="part" cx="30" cy="30" r="5"/>`);
    expect(good.doc.entities).toMatchObject([
      rectangle, { type: 'circle', center: { x: 30, y: 50 }, radius: 5 }, control,
    ]);
  });
});
