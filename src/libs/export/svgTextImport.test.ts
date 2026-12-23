import { describe, expect, it } from 'vitest';
import type { TextEntity } from '@core/index';
import { importSvgToCadDocument } from './svgImporter';

/** Room labels as web floor-plan editors export them: style on the group, name and area as two tspan lines. */
const PLAN_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <g id="labels" font-family="Arial" font-size="24" text-anchor="middle">
    <text x="100" y="100">Living room<tspan x="100" dy="28">43.7 m²</tspan></text>
    <text x="300" y="100"><tspan x="300" y="100">Bedroom</tspan><tspan x="300" dy="1.25em">28.9 m²</tspan></text>
    <text x="50" y="250" font-size="12" text-anchor="start">Area 72.6 m<tspan baseline-shift="super">2</tspan></text>
  </g>
</svg>`;

const PX = 25.4 / 96;

describe('SVG text import', () => {
  const texts = () =>
    importSvgToCadDocument(PLAN_SVG, 'plan', { targetUnits: 'mm' }).doc.entities.filter(
      (e): e is TextEntity => e.type === 'text',
    );

  it('keeps tspan lines apart and places each line at its own position', () => {
    const t = texts();
    expect(t.map((e) => e.text)).toEqual(['Living room', '43.7 m²', 'Bedroom', '28.9 m²', 'Area 72.6 m2']);
    const [living, livingArea, bed, bedArea] = t;
    expect(livingArea.position.x).toBeCloseTo(living.position.x, 6);
    expect(living.position.y - livingArea.position.y).toBeCloseTo(28 * PX, 6);
    expect(bed.position.y - bedArea.position.y).toBeCloseTo(1.25 * 24 * PX, 6);
  });

  it('inherits font size and text anchor from the enclosing group', () => {
    const t = texts();
    expect(t[0].height).toBeCloseTo(24 * PX, 6);
    expect(t[0].align).toBe('center');
    // The text's own attributes still win.
    expect(t[4].height).toBeCloseTo(12 * PX, 6);
    expect(t[4].align).toBe('left');
  });
});
