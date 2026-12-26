import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

describe('SVG lengths', () => {
  it.each(['120', '100%'])('measures the last three quarters of a 304.8 mm page (x2=%s)', (end) => {
    const svg = `<svg width="304.8mm" height="25.4mm" viewBox="0 0 120 10">
      <line x1="25%" x2="${end}" stroke="black"/>
    </svg>`;
    const result = importSvgToCadDocument(svg);
    expect(result.entityCount).toBe(1);
    expect(result.sizeMm.width).toBeCloseTo(228.6, 9);
    expect(result.doc.entities[0]).toMatchObject({ p1: { x: expect.closeTo(76.2) }, p2: { x: expect.closeTo(304.8) } });
  });
});
