import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

// Synthetic sheet in mm. The independent datum detects a shifted drawing.
const pivot = 'transform-box:fill-box;transform-origin:center';
const path = '<path d="M30 30H50"/>';
function sheet(body: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60"
    fill="none" stroke="black" stroke-width="1">${body}<path d="M10 45H20"/></svg>`;
  return importSvgToCadDocument(svg, 'sheet', { targetUnits: 'mm' }).doc;
}
const line = (x1: number, y1: number, x2: number, y2: number) =>
  ({ type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const datum = line(10, 15, 20, 15);

describe('SVG group fill-box in local user coordinates', () => {
  it('keeps the midpoint of a zero-height path through F2D and DXF', () => {
    const doc = sheet(`<g style="${pivot};transform:scaleX(2)">${path}</g>`);
    const saved = serializeProject(doc);
    const reopened = deserializeProject(saved);
    for (const drawing of [doc, JSON.parse(saved).document, reopened, parseDxf(writeDxf(reopened))]) {
      expect(drawing.settings.units).toBe('mm');
      expect(drawing.entities).toMatchObject([line(20, 30, 60, 30), datum]);
    }
  });

  it('uses the vertical extent of a zero-width line', () => {
    expect(sheet(`<g style="${pivot};transform:scale(2)"><line x1="25" y1="10" x2="25" y2="30"/></g>`)
      .entities).toMatchObject([line(25, 60, 25, 20), datum]);
  });

  it('uses one box for all transformed children before parent translation', () => {
    const doc = sheet(`<g transform="translate(5 3)"><g style="${pivot};transform:scaleX(-2)">
      <path d="M30 20H40"/><g transform="translate(20 0)"><path d="M30 30H40"/></g>
      <path display="none" d="M0 10H100"/></g></g>`);
    expect(doc.entities).toMatchObject([line(80, 37, 60, 37), line(40, 27, 20, 27), datum]);
  });

  it('resolves nested boxes inside out, including percentage translation', () => {
    const doc = sheet(`<g style="${pivot};transform:translateX(25%) scaleX(2)">
      <g style="${pivot};transform:scaleX(2)">${path}</g></g>`);
    expect(doc.entities).toMatchObject([line(10, 30, 90, 30), datum]);
  });

  it('measures before clipping and transforms the clip with the group', () => {
    const doc = sheet(`<defs><clipPath id="window"><rect x="35" y="20" width="20" height="20"/></clipPath></defs>
      <g clip-path="url(#window)" style="${pivot};transform:scaleX(2)">${path}</g>`);
    expect(doc.entities).toMatchObject([
      { type: 'polyline', closed: false, vertices: [{ x: 30, y: 30 }, { x: 60, y: 30 }] }, datum,
    ]);
  });

  it('uses the extrema of an unpainted curve, excluding its control point and stroke', () => {
    const doc = sheet(`<g style="${pivot};transform:scaleX(2)">
      <path d="M30 30H50"/><path stroke="none" d="M50 20Q90 25 50 30"/></g>`);
    expect(doc.entities).toMatchObject([line(10, 30, 50, 30), datum]);
  });

  it('includes a referenced circle and a polygon without generating extra entities', () => {
    const doc = sheet(`<defs><circle id="hole" cx="30" cy="30" r="5"/></defs>
      <g style="${pivot};transform:scale(2)">
        <use href="#hole" x="5"/><polygon points="50,25 60,30 50,35"/></g>`);
    expect(doc.entities).toMatchObject([
      { type: 'circle', center: { x: 25, y: 30 }, radius: 10 },
      { type: 'polyline', vertices: [{ x: 55, y: 40 }, { x: 75, y: 30 }, { x: 55, y: 20 }] }, datum,
    ]);
  });

  it('does not need sheet dimensions to resolve a local centre', () => {
    const svg = `<svg fill="none" stroke="black"><g style="${pivot};transform:scaleX(2)">${path}</g></svg>`;
    expect(importSvgToCadDocument(svg, 'drawing', { scale: 1 }).doc.entities)
      .toMatchObject([line(20, -30, 60, -30)]);
  });

  it('refuses an indeterminate text box instead of using a partial centre', () => {
    const svg = `<svg viewBox="0 0 120 60"><g style="${pivot};transform:scaleX(2)">
      ${path}<text x="60" y="30">Label</text></g></svg>`;
    const result = importSvgToCadDocument(svg);
    expect(result.entityCount).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(sheet(`<g style="${pivot};transform:translateX(5px)"><text x="60" y="30">Label</text></g>`)
      .entities).toMatchObject([{ type: 'text', position: { x: 65, y: 30 } }, datum]);
  });

  it.each([
    ['fill-box', 'transform-box:invalid', 20, 60],
    ['fill-box', 'transform-box:view-box', 0, 40],
    ['fill-box!important', 'transform-box:view-box', 20, 60],
    ['view-box', 'transform-origin:40px 30px', 20, 60],
    ['fill-box', 'transform-origin:25% 50%', 25, 65],
    ['fill-box', 'transform-origin:5px 0', 25, 65],
  ] as const)('cascades %s independently of %s', (box, override, x1, x2) => {
    const doc = sheet(`<style>.wide {transform-box:${box};transform-origin:center}</style>
      <g class="wide" style="transform:scaleX(2);${override}">${path}</g>`);
    expect(doc.entities).toMatchObject([line(x1, 30, x2, 30), datum]);
  });
});
