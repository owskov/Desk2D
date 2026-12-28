import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const stroke = (attrs = '') => `<line x1="10" x2="40" y1="110" y2="110"${attrs ? ' ' + attrs : ''}/>`;
const read = (body: string) => importSvgToCadDocument(
  `<svg xmlns="http://www.w3.org/2000/svg" width="160mm" height="130mm" viewBox="0 0 160 130" stroke="black" stroke-width="1" fill="none">${body}</svg>`,
  'visibility',
);
const visible = stroke('visibility="visible"');
const expected = [{ type: 'line', p1: { x: 10, y: 20 }, p2: { x: 40, y: 20 } }];

describe('SVG paint before creating cutting geometry', () => {
  const rect = '<rect x="46" y="45" width="17" height="8" fill="black" stroke="none"/>';
  const page = (attrs: string, body: string) =>
    `<svg width="160mm" height="130mm" viewBox="0 0 160 130" stroke="black" fill="none" ${attrs}>${body}</svg>`;

  it.each(['opacity="0"', 'style="opacity:0%"', 'style="opacity:0 !important;opacity:1"',
    'style="display:none !important;display:inline"'])('suppresses an entire page with %s', attrs => {
    for (const shape of [rect, rect.replace('<rect', '<rect style="fill:black"')]) {
      for (const outlinesOnly of [false, true]) {
        const result = importSvgToCadDocument(page(attrs, shape + visible), 'empty', { outlinesOnly });
        expect(result.doc.entities).toEqual([]);
        expect(result.fillCount).toBe(0);
        expect(result.sizeMm).toEqual({ width: 0, height: 0 });
      }
    }
  });

  it('checks fill and stroke independently even in outline-only imports', () => {
    const body = `<g style="opacity:0 !important">${visible}</g>
      <g style="fill-opacity:0 !important">${rect}</g>
      <g color="#abc0">${rect.replace('black', 'currentColor')}</g>
      ${stroke('style="stroke-opacity:0 !important"')}
      ${rect.replace('black', 'rgba(0,0,0,0)')}
      <g visibility="hidden">${visible}</g>`;
    for (const outlinesOnly of [false, true]) {
      expect(importSvgToCadDocument(page('', body), 'mixed', { outlinesOnly }).doc.entities).toMatchObject(expected);
    }
  });

  it('keeps partially painted children and their independent visible strokes', () => {
    const body = `<g style="opacity:40% !important;opacity:0">${rect}</g>
      <g fill-opacity="0">${rect.replace('stroke="none"', 'stroke="red"')}</g>`;
    expect(read(body).doc.entities).toMatchObject([{ type: 'hatch', solidOpacity: 0.4 }, { type: 'polyline' }]);
  });
});

describe('SVG visibility inheritance', () => {
  it.each([
    `<g visibility="hidden">${visible}</g>`,
    `<g style="visibility:hidden">${stroke('style="visibility:visible"')}</g>`,
    `<switch><g visibility="hidden">${visible}</g></switch>`,
  ])('keeps the visible stroke through save and reopen for %s', body => {
    const { doc, sizeMm } = read(body);
    expect(doc.entities).toMatchObject(expected);
    expect(sizeMm).toEqual({ width: 30, height: 0 });
    const f2d = serializeProject(doc);
    expect(JSON.parse(f2d).document.entities).toMatchObject(expected);
    expect(deserializeProject(f2d).entities).toMatchObject(expected);
    expect(parseDxf(writeDxf(doc)).entities).toMatchObject(expected);
  });

  it('inherits through groups without exposing siblings, hidden fills or suppressed subtrees', () => {
    const { doc } = read(`<g visibility="hidden">
      <g>${stroke()}${stroke('visibility="inherit"')}</g>
      <rect width="20" height="10" stroke="none" fill="black"/>
      <g display="none">${visible}</g><g style="display:none">${visible}</g>
      <g opacity="0">${visible}</g>
      <g transform="translate(5 0)" style="visibility:visible">
        ${stroke()}${stroke('visibility="visible" style="visibility:hidden"')}
      </g>
      ${stroke()}
    </g>${stroke()}`);
    expect(doc.entities).toMatchObject([
      { type: 'line', p1: { x: 15, y: 20 }, p2: { x: 45, y: 20 } }, ...expected,
    ]);
  });

  it('respects inline priority and never restores a display:none subtree', () => {
    const body = `<g visibility="hidden">
      ${stroke('style="visibility:visible !important; visibility:hidden"')}
      ${stroke('style="visibility:hidden !important; visibility:visible"')}
      <g style="display:none !important">${visible}</g>
    </g>`;
    expect(read(body).doc.entities).toMatchObject(expected);
    expect(importSvgToCadDocument(`<svg display="none" stroke="black">${body}</svg>`, 'hidden').entityCount).toBe(0);
  });

  it('inherits visibility through the root and referenced unitless viewports', () => {
    const svg = `<svg stroke="black" fill="none" visibility="hidden">
      <defs><symbol id="part" visibility="visible">${stroke()}</symbol></defs>
      ${stroke()}<use href="#part"/>
    </svg>`;
    expect(importSvgToCadDocument(svg, 'root', { scale: 1 }).entityCount).toBe(1);
    expect(importSvgToCadDocument(svg.replace('<symbol', '<symbol display="none"'), 'none', { scale: 1 }).entityCount).toBe(0);
  });

  it('respects the ancestor clip when a referenced group restores visibility', () => {
    const { doc } = read(`<defs>
      <clipPath id="window"><rect width="30" height="130"/></clipPath>
      <g id="part">${visible}${stroke()}</g>
    </defs>
    <g visibility="hidden" clip-path="url(#window)"><use href="#part"/></g>
    <use href="#part" display="none"/>`);
    expect(doc.entities).toMatchObject([{ type: 'polyline', vertices: [{ x: 10, y: 20 }, { x: 30, y: 20 }] }]);
  });
});
