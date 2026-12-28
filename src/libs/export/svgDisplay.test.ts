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
  it.each([
    [String.raw`d\69splay:inline`, 2],
    [String.raw`\64 isplay:inline`, 2],
    [String.raw`d\000069splay:inline`, 2],
    [String.raw`di\splay:inline`, 2],
    [String.raw`display:\69 nline`, 2],
    [String.raw`display:inline !\69mportant; display:none`, 2],
    [String.raw`display:inline; d\69 splay:n\6f ne`, 1],
    [String.raw`--note:"d\69splay:inline"`, 1],
    [String.raw`d\69  splay:inline`, 1],
    [String.raw`d\69/**/splay:inline`, 1],
  ])('reads escaped display identifiers in sheets and inline styles: %s', (declaration, count) => {
    const css = `<style>.guide{display:none}.guide.part{${declaration}}</style>`;
    const inline = `class="guide" style="${declaration.replaceAll('"', '&quot;')}"`;
    for (const result of [drawing(css, 'class="part guide"'), drawing(hide, inline)]) {
      expect(result.warnings).toEqual([]);
      expect(result.entityCount).toBe(count);
    }
  });

  it('resolves escaped class names without turning punctuation into combinators', () => {
    expect(drawing(String.raw`<style>.g\75 ide{display:none}</style>`).entityCount).toBe(1);
    const ambiguous = drawing(String.raw`<style>.guide\2e part{display:none}</style>`, 'class="guide part"');
    expect(ambiguous.doc.entities).toEqual([]);
    expect(ambiguous.warnings.join(' ')).toMatch(/CSS/);
  });

  it.each([
    '<path d="M5 5H25" class="guide"/>',
    '<line x1="5" x2="25" y1="5" y2="5" style="display:contents"/>',
    '<path d="M5 5H25" display="contents"/>',
    '<circle cx="10" cy="8" r="3" class="guide"/>',
  ])('does not draw a shape with display:contents: %s', body => {
    const result = drawing('<style>.guide{display:contents}</style>', '', body);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([{ type: 'line', p1: { x: 15, y: 20 }, p2: { x: 65, y: 20 } }]);
  });

  it('keeps visible children of a contents group and suppresses hidden ones', () => {
    const body = `<g class="guide"><g>${stroke}/></g>${stroke} display="none"/></g>`;
    const result = drawing('<style>.guide{display:contents}</style>', '', body);
    expect(result.doc.entities).toMatchObject([
      { type: 'line', p1: { x: 15, y: 20 } }, { type: 'line', p1: { x: 5, y: 35 } },
    ]);
  });

  it('applies contents only if it wins the cascade', () => {
    const css = '<style>.guide{display:contents}.part.guide{display:inline}</style>';
    expect(drawing(css, 'class="guide part"').entityCount).toBe(2);
    expect(drawing(css, 'class="guide" style="display:inline"').entityCount).toBe(2);
    expect(drawing('<style>.guide{display:contents!important}</style>', 'class="guide" style="display:inline"').entityCount).toBe(1);
  });

  it.each([
    ['g/**/path', 2], ['g /**/path', 1], ['g/**/ path', 1], ['g/**/>path', 1],
    ['g/**//**/path', 2], ['.guide/**/keep', 2], ['g/**/.guide', 1],
  ])('does not create a descendant combinator from comments in %s', (selector, count) => {
    const body = `<g class="guide">${stroke} class="keep"/></g>`;
    const rule = `${selector}{display:none}`;
    for (const sheet of [rule, `@media screen { ${rule} }`]) {
      expect(drawing(`<style>${sheet}</style>`, '', body).entityCount).toBe(count);
    }
  });

  it.each(['g', 'a', 'svg'])('keeps visible children of a %s with display:contents', tag => {
    const css = '<style>.guide{display:contents}</style>';
    expect(drawing(css, '', `<${tag} class="guide">${stroke}/></${tag}>`).entityCount).toBe(2);
  });

  it('still draws a contents use instance', () => {
    const body = `<defs>${stroke} id="edge"/></defs><use href="#edge" class="guide"/>`;
    expect(drawing('<style>.guide{display:contents}</style>', '', body).entityCount).toBe(2);
  });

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

  it.each([
    ['.guide{display:none}.guide.keep{display:inline}', 2],
    ['.guide{display:none}.guide/**/.keep{display:inline}', 2],
    ['.guide{display:none}@media screen {svg .guide{display:inline}}', 2],
    ['.guide.keep{display:inline}.guide{display:none}', 2],
    ['.guide{display:none}svg .guide{display:inline}', 2],
    ['svg .guide{display:inline}.guide{display:none}', 2],
    ['svg .guide{display:none}.guide{display:inline}', 1],
    ['.guide{display:none}.guide.keeper{display:inline}', 1],
    ['.guide{display:none}.other .guide{display:inline}', 1],
    ['.guide{display:none}g > .guide{display:inline}', 2],
    ['.guide{display:none}svg > .guide{display:inline}', 1],
    ['.guide{display:none}svg > g > path.guide.keep{display:inline}', 2],
    ['.guide{display:none}g.guide.keep{display:inline}', 1],
    ['.guide{display:none}path.keep.guide, .other{display:inline}', 2],
    ['.guide.keep{display:none}.keep.guide{display:inline}', 2],
    ['.keep.guide{display:inline}.guide.keep{display:none}', 1],
    ['.guide{display:none!important}.guide.keep{display:inline}', 1],
    ['.guide{display:none!important}.guide.keep{display:inline!important}', 2],
    ['#edge{display:inline}.guide.keep.guide.keep.guide.keep{display:none}', 2],
    ['#edge{display:inline}.guide.keep{display:none!important}', 1],
  ])('resolves %s against the actual SVG ancestors', (css, count) => {
    const { doc, warnings } = drawing(`<style>${css}</style>`, '', `<g>${stroke} class="keep guide" id="edge"/></g>`);
    expect(warnings).toEqual([]);
    expect(doc.entities).toMatchObject([
      { type: 'line', p1: { x: 15, y: 20 }, p2: { x: 65, y: 20 } },
      { type: 'line', p1: { x: 5, y: 35 }, p2: { x: 25, y: 35 } },
    ].slice(0, count));
  });

  it('tries another ancestor when the nearest one fails a child combinator', () => {
    const css = '<style>.guide{display:none}svg > g .guide{display:inline}</style>';
    expect(drawing(css, '', `<g><g>${stroke} class="guide"/></g></g>`).entityCount).toBe(2);
  });

  it('matches a referenced path at its definition, not at the use site', () => {
    const css = '<style>.guide{display:none}defs .guide{display:inline}g .guide{display:none}</style>';
    const body = `<defs>${stroke} id="edge" class="guide"/></defs><g><use href="#edge"/></g>`;
    expect(drawing(css, '', body).entityCount).toBe(2);
  });

  it('matches the original symbol tag even when expanded as a viewport', () => {
    const body = `<defs><symbol id="edge" class="guide">${stroke}/></symbol></defs><use href="#edge"/>`;
    const css = '<style>.guide{display:none} symbol.guide{display:inline}</style>';
    expect(drawing(css, '', body).entityCount).toBe(2);
  });

  it.each([
    '.guide{display:none}.guide:is(.keep){display:inline}',
    '.guide{display:none}[class~="keep"]{display:inline}',
    '.guide{display:none} @supports (display:grid){.guide.keep{display:inline}}',
    '.guide{display:var(--mode)}',
    '.guide{display:none; &.keep {display:inline}}',
  ])('does not return a partial drawing for unresolved display in %s', css => {
    const result = drawing(`<style>${css}</style>`, 'class="guide keep"');
    expect(result.doc.entities).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/CSS/);
  });
});
