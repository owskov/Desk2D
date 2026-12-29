import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { polygonArea } from '@geom/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const box = (x: number, width: number, attrs = '') =>
  `<rect x="${x}" width="${width}" height="60" ${attrs}/>`;
const clip = (id: string, shapes: string, attrs = '') => `<clipPath id="${id}" ${attrs}>${shapes}</clipPath>`;
const ref = (id: string) => `clip-path="url(#${id})"`;
const inner = clip('inner', box(40, 40));
const bar = '<path d="M10 30H110"/>';
const read = (defs: string, after = '', subject = bar) => importSvgToCadDocument(
  `<svg width="120mm" height="60mm" viewBox="0 0 120 60" fill="none" stroke="black">
    <defs>${defs}</defs><g ${ref('outer')}>${subject}</g>${after}
  </svg>`,
);
const segment = (x1: number, x2: number) => ({
  type: 'polyline', closed: false, vertices: [{ x: x1, y: 30 }, { x: x2, y: 30 }],
});

describe('SVG clipping of a clip path child', () => {
  it.each([0, 10])('keeps both ends after translating the child by %i mm', dx => {
    const child = box(20, 80, `transform="translate(${dx} 0)" ${ref('inner')}`);
    const { doc, skipped } = read(inner + clip('outer', child));
    const expected = segment(40 + dx, 80 + dx);
    expect(skipped.clipPaths).toBe(0);
    expect(doc.entities).toMatchObject([expected]);
    const saved = serializeProject(doc);
    expect(JSON.parse(saved).document.entities).toMatchObject([expected]);
    const back = deserializeProject(saved);
    expect(back.entities).toMatchObject([expected]);
    const profile = getDefaultLaserProfile();
    const clean = cleanDocumentForLaser(back, profile);
    for (const format of ['R12', 'R2000'] as const) {
      const { text } = writeLaserDxf(clean, { ...profile.output, format }, 'segment');
      expect(parseDxf(text).entities).toMatchObject([{ ...expected, layer: 'CUT' }]);
    }
  });

  it('keeps definition geometry out of outline-only imports', () => {
    const defs = inner + clip('outer', box(20, 80, ref('inner')));
    const svg = `<svg width="120mm" height="60mm" viewBox="0 0 120 60" fill="none" stroke="black">
      <defs>${defs}</defs><g ${ref('outer')}>${bar}</g></svg>`;
    expect(importSvgToCadDocument(svg, 'outlines', { outlinesOnly: true }).doc.entities)
      .toMatchObject([segment(40, 80)]);
  });

  it('intersects each silhouette before uniting siblings and leaves the next stroke alone', () => {
    const shapes = box(20, 35, ref('inner')) + box(65, 35, ref('inner')) + box(75, 20);
    const { doc } = read(inner + clip('outer', shapes), '<line x1="5" x2="115" y1="10" y2="10"/>');
    expect(doc.entities).toMatchObject([
      segment(40, 55), segment(65, 95), { type: 'line', p1: { x: 5, y: 50 }, p2: { x: 115, y: 50 } },
    ]);
  });

  it('preserves holes and intersects a further ancestor clip', () => {
    const frame = '<path clip-rule="evenodd" d="M15 5H105V55H15Z M50 15H70V45H50Z"/>';
    const defs = inner + clip('frame', frame) + clip('outer', box(20, 80, ref('frame')));
    expect(read(defs, '', `<g ${ref('inner')}>${bar}</g>`).doc.entities)
      .toMatchObject([segment(40, 50), segment(70, 80)]);
  });

  it('intersects the actual angled edges through three levels for strokes and fills', () => {
    const defs = clip('triangle', '<path d="M20 0H100L60 60Z"/>') +
      clip('inner', box(10, 100, ref('triangle'))) + clip('outer', box(30, 60, ref('inner')));
    expect(read(defs).doc.entities).toMatchObject([segment(40, 80)]);
    const { doc } = read(defs, '', '<rect width="120" height="60" fill="red" stroke="none"/>');
    expect(doc.entities).toHaveLength(1);
    const [entity] = doc.entities;
    if (entity.type !== 'hatch') throw new Error('Expected the clipped fill');
    expect(entity.loops).toHaveLength(1);
    expect(polygonArea(entity.loops[0])).toBeCloseTo(2400 - 2 * 75);
  });

  it('does not replace a disjoint intersection with either original shape', () => {
    expect(read(inner + clip('outer', box(12, 15, ref('inner')))).doc.entities).toEqual([]);
  });

  it('applies a clip on the definition itself to its entire union', () => {
    const outer = clip('outer', box(20, 40) + box(50, 50), ref('inner'));
    expect(read(inner + outer).doc.entities).toMatchObject([segment(40, 80)]);
  });

  it.each([1, 2, 100])('bounds a chain of %i references without widening a clipped stroke', count => {
    const ids = ['outer', ...Array.from({ length: count - 1 }, (_, i) => 'c' + i)];
    const defs = ids.map((id, i) => clip(id, box(20, 80, ref(ids[i + 1] ?? 'outer')))).join('');
    const { doc, skipped } = read(defs + inner, `<g ${ref('inner')}>${bar}</g>`);
    expect(doc.entities).toMatchObject([segment(40, 80)]);
    expect(skipped.clipPaths).toBeGreaterThan(0);
  });
});
