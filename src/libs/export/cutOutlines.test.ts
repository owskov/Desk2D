import { expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { analyzeCamContours } from '@cam/camOps';
import { extractNestableParts } from '@cam/nestingEngine';
import { prepareAiForLaser } from '../laser/aiToLaser';
import { cutOutlines, hasUnstrokedFills, missingOutlines } from './cutOutlines';
import { deserializeProject, serializeProject } from './projectIO';

const svg = (body: string) => importSvgToCadDocument('<svg width="200mm" height="100mm" viewBox="0 0 200 100">' + body + '</svg>').doc;

it.each([{ solidOpacity: 0 }, { transparency: 1 }, { visible: false }])(
  'retains a legacy hidden fill without tracing it (%j)', hidden => {
    const source = svg('<rect x="46" y="45" width="17" height="8"/>');
    Object.assign(source.entities[0], hidden);
    const doc = deserializeProject(serializeProject(source));
    const fill = doc.entities[0];
    expect(hasUnstrokedFills(doc)).toBe(false);
    expect(missingOutlines(doc, new Set([fill.id]))).toEqual([]);
    for (const mode of ['fills', 'both', 'outlines'] as const) {
      const result = cutOutlines(doc, mode);
      expect(result.entities).toEqual([fill]);
      expect(cleanDocumentForLaser(result, getDefaultLaserProfile()).kept).toEqual([]);
    }
  },
);

it('traces only the partially visible neighbor of a transparent fill', () => {
  const doc = svg('<rect width="17" height="8"/><rect x="46" width="17" height="8" opacity=".4"/>');
  Object.assign(doc.entities[0], { solidOpacity: 0 });
  expect(hasUnstrokedFills(doc)).toBe(true);
  expect(missingOutlines(doc, new Set())).toMatchObject([{ type: 'polyline', closed: true,
    vertices: [{ x: 46 }, { x: 63 }, { x: 63 }, { x: 46 }] }]);
  expect(cutOutlines(doc, 'outlines').entities.map(e => e.type)).toEqual(['hatch', 'polyline']);
});
const plate = '<path fill-rule="evenodd" d="M0 0H200V100H0Z M62 50A22 22 0 1 0 18 50A22 22 0 1 0 62 50Z M182 50A22 22 0 1 0 138 50A22 22 0 1 0 182 50Z M84 26H116V74H84Z"/><circle cx="40" cy="50" r="8"/><circle cx="160" cy="50" r="8"/>';

it('keeps six cut boundaries including concentric islands without changing the source', () => {
  const d = svg(plate);
  expect(hasUnstrokedFills(d)).toBe(true);
  for (const mode of ['both', 'outlines'] as const) {
    const doc = cutOutlines(d, mode);
    expect(doc.entities.filter(e => e.type === 'hatch')).toHaveLength(mode === 'both' ? 3 : 0);
    expect(doc.entities.filter(e => e.type === 'circle')).toHaveLength(4);
    expect(analyzeCamContours(doc).contours).toHaveLength(6);
    expect(extractNestableParts(doc).parts.flatMap(p => p.sourceEntityIds)).toHaveLength(6);
    expect(prepareAiForLaser(doc).cutEntities).toHaveLength(6);
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile()).closedContours).toBe(6);
    expect(cutOutlines(doc, 'both').entities.length).toBe(doc.entities.length);
  }
  expect(d.entities).toHaveLength(3);
  expect(cutOutlines(d, 'fills')).toBe(d);
});

it('does not duplicate strokes, also when the file paints a separate reversed path', () => {
  const stroke = '<rect width="100" height="50" stroke="red"/>';
  expect(hasUnstrokedFills(svg(stroke))).toBe(false);
  const doc = svg(stroke + '<circle cx="50" cy="30" r="10"/>');
  expect(cutOutlines(doc, 'outlines').entities.map(e => e.type)).toEqual(['polyline', 'circle']);
  const pair = svg('<rect width="100" height="50"/><path d="M100 0H0V50H100Z" fill="none" stroke="red"/>');
  expect(cutOutlines(pair, 'both').entities).toHaveLength(2);
  expect(hasUnstrokedFills(pair)).toBe(false);
});

it('respects winding, clip boundaries, and a slight oval', () => {
  const doc = svg('<defs><clipPath id="window"><rect width="20" height="50"/></clipPath></defs><rect clip-path="url(#window)" width="60" height="50"/><ellipse cx="70" cy="32" rx="20" ry="19.99"/>');
  const cut = cutOutlines(doc, 'outlines');
  expect(cut.entities.map(e => e.type)).toEqual(['polyline','polyline']);
  const e = cut.entities[0];
  expect(e.type === 'polyline' && Math.max(...e.vertices.map(v => v.x))).toBe(20);
  expect(cutOutlines(svg('<path d="M0 0H100V50H0Z M10 10H40V40H10Z"/>'), 'outlines').entities).toHaveLength(1);
});
