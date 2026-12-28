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
