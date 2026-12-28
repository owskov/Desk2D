import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

function drawing(body: string) {
  return importSvgToCadDocument(`<svg xmlns="http://www.w3.org/2000/svg" width="160mm" height="130mm"
    viewBox="0 0 160 130" stroke="black" fill="none">
    <line x1="112" x2="132" y1="100" y2="100"/>${body}</svg>`, 'cascade', { languageMatches: new Map([['en', true]]) });
}

const line = (x: number, x2: number, y: number) => ({ type: 'line', p1: { x, y }, p2: { x: x2, y } });
const control = line(112, 132, 30);

describe('CSS cascade before SVG clipping and paint', () => {
  it.each([
    ['sheet', ['class="zero"', 'class="back" style="opacity:0"', 'class="hide"', 'class="show" visibility="hidden"']],
    ['escaped inline', [
      String.raw`style="op\61 city:0!important;opacity:1"`, String.raw`style="op\61 city:1!important;opacity:0"`,
      'style="opacity:0!important;opacity:1"', 'style="opacity:1!important;opacity:0"',
    ]],
  ] as const)('checks the actual clipped paths for %s even when count and length match', (_, attrs) => {
    const { doc, warnings } = drawing(String.raw`
      <style>.zero{opacity:0}.back{opacity:1!important}.hide{visibility:hidden}.show{visibility:visible}</style>
      <defs><clipPath id="box"><rect x="18" width="28" y="5" height="115"/></clipPath></defs>
      <g systemLanguage="en" clip-path="url(#box)">${attrs.map((a, i) =>
        `<g ${a}><path d="M2 ${10 + i * 12}H98"/></g>`).join('')}</g>`);
    expect(warnings).toEqual([]);
    const clipped = (y: number) => ({ type: 'polyline', closed: false, vertices: [{ x: 18, y }, { x: 46, y }] });
    expect(doc.entities).toMatchObject([control, clipped(108), clipped(84)]);
  });

  it('cascades independently by importance, specificity and source order before inheriting', () => {
    const { doc } = drawing(String.raw`<style>
      #a{opacity:0;visibility:hidden}.g{op\61 city:1 !\69mportant;visibility:visible}
      .g > path{vis\69 bility:v\69sible; stroke-opacity:0}
      .g > .keep{stroke-op\61 city:1}.g > .keep{stroke-opacity:0}
      </style><g id="a" class="g" opacity="0" style="opacity:0">
      <path d="M2 10H30" class="keep"/><path d="M2 22H30" style="stroke-opacity:1"/>
      <path d="M2 34H30" style="visibility:hidden!important;visibility:visible;stroke-opacity:1"/>
      </g>`);
    expect(doc.entities).toMatchObject([control, line(2, 30, 108)]);
  });

  it('applies sheet opacity and fill-opacity to solid cells and referenced viewports', () => {
    const { doc } = drawing(`<style>.off{fill-opacity:0}symbol{opacity:0}#dim{opacity:.5}</style>
      <g stroke="none" fill="black"><rect width="8" height="5" class="off"/>
      <rect x="9" width="8" height="5" id="dim"/></g>
      <defs><symbol id="part"><path d="M2 22H30"/></symbol></defs><use href="#part"/>`);
    expect(doc.entities).toMatchObject([control, { type: 'hatch', solidOpacity: .5 }]);
  });

  it('resolves escaped visibility and independent paint winners in a late style sheet', () => {
    const { doc } = drawing(String.raw`
      <path d="M2 10H30" visibility="h\69 dden"/>
      <path d="M2 22H30" class="show" visibility="hidden" style="visibility:hidden"/>
      <path d="M2 34H30" class="show" style="visibility:hidden !important"/>
      <path d="M2 46H30" class="off" stroke="red" style="stroke:blue"/>
      <style>@media screen {
        .show { v\69sibility:v\69sible !\69mportant }
        .off { str\6f ke:n\6f ne!important }
      }</style>`);
    expect(doc.entities).toMatchObject([control, line(2, 30, 108)]);
  });

  it('keeps opacity on the element distinct from cumulative opacity for explicit inherit', () => {
    const { doc } = drawing(`<style>.child{opacity:inherit;fill-opacity:initial}</style>
      <g opacity=".5" stroke="none" fill="black" fill-opacity="0">
        <g opacity=".4"><rect width="8" height="5" class="child"/></g>
      </g>`);
    expect(doc.entities).toHaveLength(2);
    expect(doc.entities[1]).toHaveProperty('type', 'hatch');
    const fill = doc.entities[1];
    if (fill.type === 'hatch') expect(fill.solidOpacity).toBeCloseTo(.08, 12);
  });

  it.each(['.g:is(.off){opacity:0}', '@supports (color:red){.g{visibility:hidden}}',
    '.g{visibility:var(--v)}', '.g{all:unset}', '.g{stroke-opacity:revert-layer}'])(
    'rejects the entire file for unresolved %s', rule => {
      const result = drawing(`<style>${rule}</style><path d="M2 10H30" class="g off"/>`);
      expect(result.doc.entities).toEqual([]);
      expect(result.warnings.join(' ')).toMatch(/CSS/);
    });
});
