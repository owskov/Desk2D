import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument, inspectSvgSize } from './svgImporter';

const shapes = `<ellipse cx="30" cy="30" rx="1em" ry=".5em"/>
  <circle cx="60" cy="30" r=".5em"/><rect x="80" y="25" width="2em" height="1em"/>`;
const line = { type: 'line', p1: { x: 10, y: 10 }, p2: { x: 20, y: 10 } };
function read(body: string, root = '') {
  return importSvgToCadDocument(`<svg width="120mm" height="80mm" viewBox="0 0 120 80" fill="none" stroke="black" ${root}>
    ${body}<path d="M10 70H20"/></svg>`);
}

describe('SVG font-relative geometry', () => {
  it.each([
    ['group class', '.part{font-size:10px}', 'font-size="12"'],
    ['source order', '.part{font-size:6px}.part{font-size:10px}', ''],
    ['specificity', 'g.part{font-size:10px}.part{font-size:7px}', ''],
    ['inline', 'g.part{font-size:9px}', 'style="font-size:10px"'],
    ['important', '.part{font-size:10px!important}', 'style="font-size:8px"'],
    ['inline important', '.part{font-size:9px!important}', 'style="font-size:10px!important"'],
    ['invalid overrides', '.part{font-size:10px;font-size:-2px!important}', 'style="font-size:12;font-size:bad"'],
    ['shorthand', '.part{font:10px sans-serif}', 'font-size="12"'],
    ['shorthand after size', '.part{font-size:7px;font:italic small-caps 700 condensed 7.5pt/1.2 "Open Sans", serif}', ''],
    ['size after shorthand', '.part{font:14px serif;font-size:10px}', ''],
    ['important shorthand', '.part{font:10px / normal sans-serif !important;font-size:12px}', 'style="font-size:8px"'],
    ['important size', '.part{font-size:10px!important}', 'style="font:12px serif"'],
    ['inline shorthand', 'g.part{font-size:12px}', 'style="font:bold 10px/12px sans-serif"'],
    ['invalid shorthand', '.part{font-size:10px;font:12px;font:14 sans-serif;font:-1px serif;font:9px/ serif}', ''],
    ['angle and weight', '.part{font:oblique 12deg 500 10px/120% serif}', ''],
    ['invalid angle and repeated weight', '.part{font:10px serif;font:oblique 120deg 8px serif;font:bold 500 6px serif}', ''],
    ['comment and family list', '.part{FONT:10PX/**/"Cut, A", sans-serif}', ''],
  ])('uses the winning size in mm without changing the control line (%s)', (_, css, attrs) => {
    const result = read(`<style>${css}</style><g class="part" ${attrs}><g>${shapes}</g></g>`);
    expect(result.physical).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.doc.entities).toMatchObject([
      { type: 'ellipse', center: { x: 30, y: 50 }, rx: 10, ry: 5 },
      { type: 'circle', center: { x: 60, y: 50 }, radius: 5 },
      { type: 'polyline', closed: true, vertices: [{ x: 80, y: 55 }, { x: 100, y: 55 }, { x: 100, y: 45 }, { x: 80, y: 45 }] },
      line,
    ]);
  });

  it('uses the same inline size for the page preview and import', () => {
    const svg = '<svg width="2em" height="1em" style="font:10mm sans-serif!important;font-size:6px">' +
      '<circle cx="1em" cy=".5em" r=".5em" fill="none" stroke="black"/></svg>';
    expect(inspectSvgSize(svg)).toMatchObject({ widthMm: 20, heightMm: 10, physical: true });
    expect(importSvgToCadDocument(svg).doc.entities[0]).toMatchObject({ type: 'circle', radius: expect.closeTo(5, 10) });
  });

  it('resolves shorthand relative to the parent once, then applies local sizes and CSS corners', () => {
    const result = read(`<style>.outer{font:20px serif}.inner{font:50% sans-serif}
      rect{rx:.4em;ry:.4em} circle{font:inherit}</style>
      <g class="outer"><g class="inner"><circle font-size="18" r=".5em"/>
        <ellipse style="font:2em serif" rx=".5em" ry=".25em"/>
        <rect width="2em" height="1em"/></g><circle r=".5em"/></g>`);
    expect(result.doc.entities).toMatchObject([
      { type: 'circle', radius: 5 }, { type: 'ellipse', rx: 10, ry: 5 },
      { type: 'polyline', vertices: [
        { x: 4, y: 80 }, { x: 16, y: 80 }, { x: 20, y: 76 }, { x: 20, y: 74 },
        { x: 16, y: 70 }, { x: 4, y: 70 }, { x: 0, y: 74 }, { x: 0, y: 76 },
      ] }, { type: 'circle', radius: 10 }, line,
    ]);
  });

  it.each(['var(--font)', 'italic calc(5px + 5px) serif', 'menu', '1rem serif'])(
    'rejects a winning unresolved font %s without importing just the control line', font => {
      const css = `<style>.part{font:${font}}</style>`;
      const result = read(css + '<g class="part">' + shapes + '</g>');
      expect(result.entityCount).toBe(0);
      expect(result.warnings).toHaveLength(1);
      expect(read(css + '<g class="part" style="font-size:10px">' + shapes + '</g>').entityCount).toBe(4);
      expect(read(css + '<circle class="part" r="5"/>').entityCount).toBe(2);
    });

  it('computes relative sizes once per level and instance, including translations', () => {
    const result = read(`<style>.page{font-size:20px}.part{transform:translateX(1em);font-size:50%}</style>
      <defs><g id="hole"><circle r=".5em"/></g></defs>
      <g class="part"><use href="#hole"/></g><use x="40" href="#hole"/>`, 'class="page"');
    expect(result.doc.entities).toMatchObject([
      { type: 'circle', center: { x: 10, y: 80 }, radius: 5 },
      { type: 'circle', center: { x: 40, y: 80 }, radius: 10 }, line,
    ]);
  });

  it('only rejects unresolved sizes when they win and can affect relative lengths', () => {
    const css = '<style>.part{font-size:var(--size)}</style>';
    const unresolved = read(css + '<g class="part">' + shapes + '</g>');
    expect(unresolved.entityCount).toBe(0);
    expect(unresolved.warnings).toHaveLength(1);
    expect(read(css + '<g class="part" style="font-size:10px">' + shapes + '</g>').entityCount).toBe(4);
    expect(read(css + '<circle id="item" class="part" r="5"/>').doc.entities).toMatchObject([{ radius: 5 }, line]);
  });

  it('scales the same em geometry with the physical viewBox at either import dpi', () => {
    const svg = '<svg width="240mm" height="160mm" viewBox="0 0 120 80" fill="none" stroke="black">' +
      '<style>.part{font-size:10px}</style><g class="part"><circle r=".5em"/></g></svg>';
    for (const dpi of [72, 192]) {
      const result = importSvgToCadDocument(svg, 'scaled', { dpi });
      expect(result.physical).toBe(true);
      expect(result.doc.entities).toMatchObject([{ type: 'circle', radius: 10 }]);
    }
  });

  it('keeps zero, explicit inheritance and local overrides inside their own subtrees', () => {
    const result = read(`<style>.part{font-size:10px}.off{font-size:0}.child{font-size:inherit}</style>
      <g class="part"><circle class="off" r="1em"/><circle class="child" font-size="22" r=".5em"/>
        <circle font-size="8" r="1em"/><circle class="off" r="4"/></g><circle r="1em"/>`);
    expect(result.doc.entities).toMatchObject([{ radius: 5 }, { radius: 8 }, { radius: 4 }, { radius: 16 }, line]);
  });
});
