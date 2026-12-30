import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { DISPLAY_WARNING } from './svgDisplay';
import { importSvgToCadDocument } from './svgImporter';

const outline = 'M20 20H100V60H20Z';
const old = 'M20 20H60V40H20Z';
const control = { type: 'line', p1: { x: 10, y: 10 }, p2: { x: 20, y: 10 } };
const contour = {
  type: 'polyline', closed: true,
  vertices: [{ x: 20, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 20 }, { x: 20, y: 20 }],
};

function drawing(body: string) {
  return importSvgToCadDocument(`<svg width="120mm" height="80mm" viewBox="0 0 120 80" fill="none" stroke="black">
    ${body}<path d="M10 70H20"/></svg>`);
}

describe('SVG path geometry in CSS', () => {
  it('cascades path data and inherited font sizes independently on the same page', () => {
    const { doc } = drawing(`<style>.cut { font: 10px sans-serif; d: path('${outline}') }</style>
      <g class="cut"><circle cx="60" cy="30" r=".5em"/>
        <path class="cut"/><path class="cut" d="${old}" style="d:none"/>
      </g>`);
    for (const copy of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
      expect(copy.entities).toMatchObject([
        { type: 'circle', center: { x: 60, y: 50 }, radius: 5 }, contour, control,
      ]);
    }
  });

  it.each([
    ['direct', `<path d="${outline}"/>`, true],
    ['override', `<path d="${old}" style="d:path('${outline}')"/>`, true],
    ['CSS only', `<path style="d:path('${outline}')"/>`, true],
    ['no contour', `<path d="${outline}" style="d:none"/>`, false],
    ['empty path', `<path d="${outline}" style="d:path('')"/>`, false],
    ['initial', `<path d="${outline}" style="d:initial"/>`, false],
    ['unset', `<path d="${outline}" style="d:unset"/>`, false],
    ['revert', `<path d="${outline}" style="d:revert"/>`, false],
    ['sheet', `<style>g > path.cut { D: PATH( "${outline}" ) }</style><g><path class="cut" d="${old}"/></g>`, true],
    ['priority', `<style>#part{d:path('${outline}')!important}.cut{d:none!important}</style>
      <path id="part" class="cut" d="${old}" style="d:none"/>`, true],
    ['order', `<style>.cut{d:none}.cut{d:path('${outline}')}</style><path class="cut" d="${old}"/>`, true],
    ['inline priority', `<style>#part{d:none!important}</style>
      <path id="part" style="d:path('${outline}')!important; d:none"/>`, true],
    ['use', `<defs><path id="cut" d="${old}" style="d:path('m0 0h80v40h-80z')"/></defs><use href="#cut" x="20" y="20"/>`, true],
  ] as const)('preserves %s and a 10 mm control line through F2D and DXF', (_, body, visible) => {
    const { doc } = drawing(body);
    for (const copy of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
      expect(copy.settings.units).toBe('mm');
      expect(copy.entities).toMatchObject(visible ? [contour, control] : [control]);
    }
  });

  it.each([
    'garbage', 'path(M1 1L2 2)', "path('L1 1')", "path('M1 1H3V')", "path('M1 1 4')",
    "path('M1 1Z4')", "path('M1 1H3X')", "path('M1,,1')", "path('M1 1A1 1 0 2 0 2 2')",
    "path(evenodd, 'M1 1H3')", "path('M1 1H3') extra", "path('M1 1L2. 4')", "path('M1 1H1e40')",
  ])('ignores the entire invalid declaration %s before comparing priorities', invalid => {
    const rule = `d:${invalid}!important`;
    expect(drawing(`<path d="${outline}" style="${rule}"/>`).doc.entities).toMatchObject([contour, control]);
    expect(drawing(`<path d="${old}" style="d:path('${outline}');${rule}"/>`).doc.entities).toMatchObject([contour, control]);
  });

  it.each([
    'M20,20 100,20 100,60 20,60z',
    'M2E1 20h80, v40h-80z',
    'M20 20A10 10 0 0140 20L40 40Z',
    'M20 20Q30 10 40 20T60 20C70 10 80 10 90 20S100 30 100 40M10 60H20',
  ])('uses the same segments as a direct path for %s', data => {
    const direct = drawing(`<path d="${data}"/>`).doc.entities;
    const css = drawing(`<path style="d:path('${data}')"/>`).doc.entities;
    expect(direct.length).toBeGreaterThan(1);
    expect(css).toMatchObject(direct.map(entity => ({ ...entity, id: expect.any(String) })));
  });

  it('checks conditional rules only when they can affect path geometry', () => {
    const sheet = '<style>@supports (d:none) { path { d:none } }</style>';
    expect(drawing(sheet).warnings).toContain(DISPLAY_WARNING);
    const result = importSvgToCadDocument(`<svg>${sheet}<rect width="8" height="4"/></svg>`);
    expect(result.doc.entities).toHaveLength(1);
  });

  it('ignores unrelated, inactive, hidden and overridden computed paths', () => {
    const result = drawing(`<style>@media print { path { d:none } }
      .absent, .cut, rect { d:var(--shape) }</style>
      <g style="d:none"><path d="${outline}" class="cut" style="d:path('${outline}')"/></g>
      <path style="display:none;d:var(--shape)"/><rect width="2" height="3"/>`);
    expect(result.doc.entities).toMatchObject([contour, { type: 'polyline' }, control]);
  });

  it.each(['var(--cut)', 'path(var(--shape))', 'inherit', "path('M0 0H2'"])('aborts the whole drawing on unresolved %s', value => {
    const result = drawing(`<path d="M0 0H2"/><path d="${old}" style="d:${value}"/>`);
    expect(result.doc.entities).toEqual([]);
    expect(result.warnings).toContain(DISPLAY_WARNING);
  });
});
