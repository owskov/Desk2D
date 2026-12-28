import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

// Synthetic 120 × 60 mm sheet. Distances alone would miss a displaced line.
function sheet(body: string) {
  const svg = `<svg width="120mm" height="60mm" viewBox="0 0 120 60" fill="none" stroke="black">${body}</svg>`;
  return importSvgToCadDocument(svg, 'sheet', { targetUnits: 'mm' }).doc;
}

describe('SVG group transform-origin', () => {
  it('keeps both hole centres and diameters at import and after saving', () => {
    const doc = sheet(`<circle cx="20" cy="30" r="5"/>
      <g style="transform-origin:40px 20px;transform:scale(2)"><circle cx="45" cy="25" r="2.5"/></g>`);
    const f2d = serializeProject(doc);
    for (const drawing of [doc, deserializeProject(f2d), parseDxf(writeDxf(doc))]) {
      expect(drawing.entities).toMatchObject([
        { type: 'circle', center: { x: 20, y: 30 }, radius: 5 },
        { type: 'circle', center: { x: 50, y: 30 }, radius: 5 },
      ]);
    }
  });

  it.each([
    'style="transform-origin:60px 30px;transform:scale(2)"',
    'style="transform:scale(2);transform-origin:50% 50%"',
    'style="transform:scale(2);transform-origin:60px"',
    'style="transform:scale(2);transform-origin:60px 30px 0px"',
    'style="transform-origin:center;transform:scale(2)"',
    'transform="scale(2)" style="transform-origin:60px 30px"',
    'transform-origin="60 30" transform="scale(2)"',
    'style="font-size:10px;transform-origin:6em 3em;transform:scale(2)"',
    'style="transform-origin:60px 30px !important;transform-origin:0 0;transform:scale(2)"',
    'style="transform-origin:center;transform-origin:bad 10px;transform:scale(2)"',
  ])('matches a flat line for %s', attrs => {
    const doc = sheet(`<g ${attrs}><path d="M45 30H75"/></g>`);
    expect(doc.entities).toMatchObject([{ type: 'line', p1: { x: 30, y: 30 }, p2: { x: 90, y: 30 } }]);
  });

  it('wraps the whole list once before applying the parent transform', () => {
    const doc = sheet(`<g transform="translate(5 4)"><g style="transform:translateX(3px) scale(2);transform-origin:40px 20px">
      <circle cx="45" cy="25" r="2.5"/></g></g>`);
    expect(doc.entities).toMatchObject([{ type: 'circle', center: { x: 58, y: 26 }, radius: 5 }]);
  });

  it('uses the off-diagonal terms for rotation about a keyword origin', () => {
    const doc = sheet(`<g style="transform-origin:bottom left;transform:rotate(90deg)">
      <circle cx="10" cy="50" r="2"/></g>`);
    const hole = doc.entities[0];
    if (hole.type !== 'circle') throw new Error('Missing hole');
    expect(hole.center.x).toBeCloseTo(10);
    expect(hole.center.y).toBeCloseTo(-10);
  });

  it.each(['', 'transform-origin:40 20', 'transform-origin:5px 2bad', '/* transform-origin:center */'])(
    'keeps the SVG zero origin when absent or invalid in CSS (%s)', origin => {
      const doc = sheet(`<g style="transform:scale(2);${origin}"><circle cx="45" cy="25" r="2.5"/></g>`);
      expect(doc.entities).toMatchObject([{ type: 'circle', center: { x: 90, y: 10 }, radius: 5 }]);
    });
});
