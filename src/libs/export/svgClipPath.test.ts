import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { polygonArea } from '@geom/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const rect = (x: number, width: number) => `<rect x="${x}" y="5" width="${width}" height="40"/>`;
const line = '<line stroke="black" x1="5" x2="95" y1="25" y2="25"/>';
const overlap = rect(10, 50) + rect(40, 50);
const read = (children: string, subject = line) => importSvgToCadDocument(
  `<svg width="100mm" height="50mm" viewBox="0 0 100 50">
    <defs><clipPath id="window">${children}</clipPath></defs>
    <g clip-path="url(#window)">${subject}</g>
  </svg>`,
);
const segment = (a: number, b: number) => ({
  type: 'polyline', closed: false, vertices: [{ x: expect.closeTo(a, 8), y: 25 }, { x: expect.closeTo(b, 8), y: 25 }],
});

describe('SVG clipPath child silhouettes', () => {
  it.each([
    { name: 'overlapping', children: overlap, expected: [segment(10, 90)] },
    { name: 'separate', children: rect(10, 30) + rect(60, 30), expected: [segment(10, 40), segment(60, 90)] },
    { name: 'duplicate', children: rect(10, 80).repeat(2), expected: [segment(10, 90)] },
    { name: 'contained', children: rect(30, 20) + rect(10, 80), expected: [segment(10, 90)] },
  ])('keeps $name regions through F2D and DXF', ({ children, expected }) => {
    const { doc, warnings } = read(children);
    expect(warnings).toEqual([]);
    expect(doc.entities).toMatchObject(expected);
    const saved = serializeProject(doc);
    expect(JSON.parse(saved).document.entities).toMatchObject(expected);
    expect(deserializeProject(saved).entities).toMatchObject(expected);
    expect(parseDxf(writeDxf(doc)).entities).toMatchObject(expected);
  });

  it('keeps holes local to their compound path and lets siblings cover part of a hole', () => {
    const frame = '<path clip-rule="evenodd" d="M10 5H90V45H10Z M30 10H70V40H30Z"/>';
    expect(read(frame + rect(20, 25)).doc.entities).toMatchObject([segment(10, 45), segment(70, 90)]);
  });

  it('unites a chain of touching and overlapping shapes without bridging the last gap', () => {
    const children = rect(70, 20) + rect(25, 30) + rect(10, 15) + rect(50, 10);
    expect(read(children).doc.entities).toMatchObject([segment(10, 60), segment(70, 90)]);
  });

  it('rejects an oversized clip instead of using a partial union', () => {
    const result = read(rect(10, 30).repeat(256) + rect(60, 30));
    expect(result.doc.entities).toEqual([]);
    expect(result.skipped.clipPaths).toBe(1);
  });

  it('intersects the child union with the parent clip and respects reflected geometry', () => {
    const child = rect(10, 50) + '<path transform="translate(90 0) scale(-1 1)" d="M0 5H50V45H0Z"/>';
    const nested = `<defs><clipPath id="inner">${child}</clipPath></defs><g clip-path="url(#inner)">${line}</g>`;
    expect(read(rect(20, 60), nested).doc.entities).toMatchObject([segment(20, 80)]);
  });

  it('clips filled geometry to the union even when three children overlap', () => {
    const { doc } = read(overlap + rect(50, 25), '<rect width="100" height="50" fill="red"/>');
    expect(doc.entities).toHaveLength(1);
    const hatch = doc.entities[0];
    if (hatch.type !== 'hatch') throw new Error('Expected a clipped hatch');
    expect(hatch.loops).toHaveLength(1);
    expect(polygonArea(hatch.loops[0])).toBeCloseTo(80 * 40);
  });
});
