import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, createBlankDocument, type DimensionEntity } from '@core/index';
import { polarPoint } from '@geom/index';
import { renderCadScene, worldToScreen } from './canvasRenderer';

type Rect = [number, number, number, number];

// Record the clip in effect at stroke time, independently of platform fonts.
function render(
  start: number, zoom: number, kind: DimensionEntity['dimType'] = 'arcLength',
  options: Pick<DimensionEntity, 'breaks' | 'textOverride'> = {},
) {
  const doc = createBlankDocument();
  const p1 = { x: -25, y: -10 };
  const dim: DimensionEntity = {
    id: 'arc-dim', type: 'dimension', dimType: kind,
    layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    p1, p2: polarPoint(p1, 60, start), p3: polarPoint(p1, 60, start + Math.PI / 2),
    textPos: polarPoint(p1, 80, start + Math.PI / 4),
    ...options,
  };
  doc.entities = [dim];
  doc.camera = { ...p1, zoom };
  doc.settings.gridVisible = false;
  const g = computeDimensionGeometry(dim, doc);
  const baseline = worldToScreen(g.textPoint, doc.camera, 1920, 1080);
  const width = 35 * zoom;
  const ascent = 7.5 * zoom;
  const descent = 0.2 * zoom;
  let path: Rect[] = [];
  let clip: Rect[] = [];
  const stack: Rect[][] = [];
  let dimensionArc = false;
  const strokes: Rect[][] = [];
  const labels: string[] = [];
  const offsets: number[] = [];
  const arrowTips: number[][] = [];
  let segments: number[][] = [];
  let cursor: number[] = [];
  const first = worldToScreen(g.dimLineStart, doc.camera, 1920, 1080);
  let brokenStroke: number[][] = [];
  const ctx = new Proxy({
    save() { stack.push(clip); },
    restore() { clip = stack.pop()!; },
    beginPath() { path = []; segments = []; dimensionArc = false; },
    moveTo(x: number, y: number) { cursor = [x, y]; },
    lineTo(x: number, y: number) { segments.push([...cursor, x, y]); cursor = [x, y]; },
    rect(...r: Rect) { path.push(r); },
    clip(rule: string) { if (rule === 'evenodd') clip = path; },
    arc(_x: number, _y: number, r: number) { dimensionArc = Math.abs(r - 80 * zoom) < 1e-6; },
    stroke() {
      if (dimensionArc) strokes.push(clip);
      if (dim.breaks && segments.length && Math.hypot(segments[0][0] - first.x, segments[0][1] - first.y) < 1e-6) {
        brokenStroke = segments;
        strokes.push(clip);
      }
    },
    fill() {
      if (segments.length === 2) {
        expect(clip).toHaveLength(0);
        arrowTips.push(segments[0].slice(0, 2));
      }
    },
    measureText(text: string) {
      // The top line has ink extending left of its advance width.
      const left = text === 'TYP' ? 22 * zoom : width / 2;
      return { width, actualBoundingBoxLeft: left, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent };
    },
    fillText(text: string, _x: number, y: number) {
      if (g.label.split('\n').includes(text)) {
        expect(clip).toHaveLength(0);
        labels.push(text);
        offsets.push(y);
      }
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  renderCadScene(ctx, 1920, 1080, doc, {
    selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, theme: 'dark', showCrosshair: false,
  });
  expect(labels).toEqual(g.label.split('\n'));
  expect(stack).toHaveLength(0);
  expect(strokes).toHaveLength(1);
  expect(computeDimensionGeometry(dim, doc)).toEqual(g);
  return { g, baseline, width, ascent, descent, rectangles: strokes[0], offsets, brokenStroke, arrowTips };
}

describe('DIMARC label clearance', () => {
  for (const zoom of [2, 6.370948]) {
    it(`keeps both rows clear while preserving the break and arrows at ${zoom} px/mm`, () => {
      const center = { x: -25, y: -10 };
      const { g, baseline, ascent, descent, offsets, brokenStroke, rectangles, arrowTips } = render(0, zoom, 'arcLength', {
        breaks: [polarPoint(center, 80, Math.PI / 9)],
        textOverride: 'TYP\n<>',
      });
      expect(g.label).toBe('TYP\n⌒94.25');
      expect(offsets[0]).toBeCloseTo(-10 * zoom * 1.05 * 1.2);
      expect(offsets[1]).toBe(0);
      expect(rectangles).toHaveLength(2);
      const [x, y, w, h] = rectangles[1];
      expect(x).toBeLessThan(baseline.x - 22 * zoom);
      expect(x + w).toBeGreaterThan(baseline.x + 17.5 * zoom);
      expect(y).toBeLessThan(baseline.y + offsets[0] - ascent);
      expect(y + h).toBeGreaterThan(baseline.y + descent);
      expect(arrowTips).toHaveLength(2);
      expect(arrowTips[0]).toEqual([960 + 80 * zoom, 540]);
      expect(arrowTips[1][0]).toBeCloseTo(960);
      expect(arrowTips[1][1]).toBeCloseTo(540 - 80 * zoom);
      // A 4.5 mm break centred at 20 degrees survives the label clip.
      const angle = (x: number, y: number) => Math.atan2(540 - y, x - 960);
      const ends = brokenStroke.map(([, , x, y]) => angle(x, y));
      const starts = brokenStroke.map(([x, y]) => angle(x, y));
      expect(ends).toContainEqual(expect.closeTo(Math.PI / 9 - 2.25 / 80, 8));
      expect(starts).toContainEqual(expect.closeTo(Math.PI / 9 + 2.25 / 80, 8));
      expect(starts.some((a, i) => a < Math.PI / 9 && ends[i] > Math.PI / 9)).toBe(false);
    });

    it.each([0, 45])(`keeps the full label clear at %i degrees and ${zoom} px/mm`, degrees => {
      const start = degrees * Math.PI / 180;
      const { g, baseline, width, ascent, descent, rectangles } = render(start, zoom);
      expect(g.label).toBe('⌒94.25');
      expect(g.value).toBeCloseTo(30 * Math.PI, 10);
      expect(g.arc!.radius).toBeCloseTo(80, 10);
      expect(g.textPoint).toEqual(polarPoint(g.arc!.center, 86.5, start + Math.PI / 4));
      const visible = (x: number, y: number) => !rectangles.length ||
        rectangles.filter(([l, t, w, h]) => x >= l && x <= l + w && y >= t && y <= t + h).length % 2 === 1;
      let overlaps = 0;
      for (let i = 0; i <= 900; i++) {
        const a = start + i * Math.PI / 1800;
        const x = 960 + 80 * zoom * Math.cos(a);
        const y = 540 - 80 * zoom * Math.sin(a);
        const nearLabel = Math.abs(x - baseline.x) <= width / 2 + 1 &&
          y >= baseline.y - ascent - 1 && y <= baseline.y + descent + 1;
        if (nearLabel) overlaps++;
        if (nearLabel || degrees === 45 || i === 0 || i === 900) expect(visible(x, y)).toBe(!nearLabel);
      }
      expect(overlaps > 0).toBe(degrees === 0);
    });
  }

  it('leaves angular dimensions alone', () => {
    expect(render(0, 2, 'angular').rectangles).toHaveLength(0);
  });
});
