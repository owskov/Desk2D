import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const stroke = '<path d="M5 5H25"';
function drawing(css: string, attrs = 'class="guide"', body = `${stroke} ${attrs}/>`) {
  return importSvgToCadDocument(`<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm"
    viewBox="0 0 80 40" fill="none" stroke="black">
    <path d="M15 20H65"/>${body}${css}</svg>`, 'lines', { targetUnits: 'mm' });
}

describe('embedded SVG display rules', () => {
  const hide = '<style>.guide { display: none }</style>';
  it('excludes a guide from import size and both saved formats', () => {
    const { doc, sizeMm } = drawing(hide);
    expect(sizeMm).toEqual({ width: 50, height: 0 });
    const f2d = serializeProject(doc);
    const dxf = writeDxf(doc);
    for (const result of [doc, JSON.parse(f2d).document, deserializeProject(f2d), parseDxf(dxf)]) {
      expect(result.settings.units).toBe('mm');
      expect(result.entities).toMatchObject([{ type: 'line', p1: { x: 15, y: 20 }, p2: { x: 65, y: 20 } }]);
    }
    expect(dxf.split(/\r?\nLINE\r?\n/)).toHaveLength(2);
  });

  it.each([
    ['.guide { display:none }', 'class="part guide" display="inline"'],
    ['.cut, path.guide { DISPLAY: /* unused */ NONE }', 'class="guide"'],
    ['<![CDATA[.guide { display:none }]]>', 'class="guide"'],
    ['.guide { display:none !important }', 'class="guide" style="display:inline"'],
    ['.guide { display:none!important;display:inline }', 'class="guide"'],
    ['.guide { display:none;display:bogus }', 'class="guide"'],
    ['.part {display:inline} .guide {display:none}', 'class="guide part"'],
    ['.guide {display:none} .other {display:inline}', 'class="guide"'],
    ['@import "ignored"; .guide {display:none}', 'class="guide"'],
    ['.guide {display:inline}', 'class="guide" style="display:none!important"'],
    ['#hidden {display:none} .guide {display:inline}', 'id="hidden" class="guide"'],
  ])('hides the matching stroke for %s / %s', (css, attrs) => {
    expect(drawing(`<style>${css}</style>`, attrs).doc.entities).toHaveLength(1);
  });

  it.each([
    [hide, 'class="guideline Guide"'],
    [hide, 'class="guide" style="display:inline"'],
    [hide + '<style>.part {display:block}</style>', 'class="part guide"'],
    [hide + '<style>#keep {display:inline}</style>', 'class="guide" id="keep"'],
    ['<style>.guide { display:none!important }</style>', 'class="guide" style="display:inline!important"'],
    ['<style>/* .guide {display:none} */ .part {--s:"}; display:none;"}</style>', 'class="part guide"'],
    ['<style>@media print { .guide {display:none} }</style>', 'class="guide"'],
    ['<style media="print">.guide {display:none}</style>', 'class="guide"'],
    [`<metadata>${hide}</metadata>`, 'class="guide"'],
    [`<foreignObject>${hide}</foreignObject>`, 'class="guide"'],
    ['<style type="text/plain">.guide {display:none}</style>', 'class="guide"'],
    ['<style>.other .guide {display:none}</style>', 'class="guide"'],
    ['<style>g.guide {display:none}</style>', 'class="guide"'],
    ['<script>.guide {display:none}</script>', 'class="guide"'],
  ])('keeps visible geometry for %s / %s', (css, attrs) => {
    expect(drawing(css, attrs).doc.entities).toHaveLength(2);
  });

  it('skips hidden groups and instances without changing visible uses', () => {
    const body = `<defs>${stroke} id="edge"/></defs>
      <g class="guide"><use href="#edge" style="display:inline"/></g>
      <use class="guide" href="#edge"/><use href="#edge" x="7"/>`;
    expect(drawing(hide, '', body).doc.entities).toMatchObject([
      { type: 'line', p1: { x: 15, y: 20 } }, { type: 'line', p1: { x: 12, y: 35 } },
    ]);
  });

  it('applies sheets inside defs and excludes hidden strokes before sizing cut outlines', () => {
    const svg = `<svg width="80mm" height="40mm" viewBox="0 0 80 40" fill="none" stroke="black">
      <defs>${hide}</defs><path d="M15 20H65"/>${stroke} class="guide"/></svg>`;
    const { doc } = importSvgToCadDocument(svg, 'cut', { targetUnits: 'mm', outlinesOnly: true, widthMm: 100 });
    expect(doc.entities).toMatchObject([{ type: 'line', p1: { x: 30, y: 40 }, p2: { x: 130, y: 40 } }]);
  });
});
