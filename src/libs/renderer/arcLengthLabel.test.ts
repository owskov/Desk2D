import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, createBlankDocument, type DimensionEntity } from '@core/index';
import { polarPoint } from '@geom/index';
import { renderCadScene, worldToScreen } from './canvasRenderer';

type Rect = [number, number, number, number];

// Record the clip in effect at stroke time, independently of platform fonts.
function render(start: number, zoom: number, kind: DimensionEntity['dimType'] = 'arcLength') {
  const doc = createBlankDocument();
  const p1 = { x: -25, y: -10 };
  const dim: DimensionEntity = {
    id: 'arc-dim', type: 'dimension', dimType: kind,
    layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    p1, p2: polarPoint(p1, 60, start), p3: polarPoint(p1, 60, start + Math.PI / 2),
    textPos: polarPoint(p1, 80, start + Math.PI / 4),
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
  const ctx = new Proxy({
    save() { stack.push(clip); },
    restore() { clip = stack.pop()!; },
    beginPath() { path = []; dimensionArc = false; },
    rect(...r: Rect) { path.push(r); },
    clip(rule: string) { if (rule === 'evenodd') clip = path; },
    arc(_x: number, _y: number, r: number) { dimensionArc = Math.abs(r - 80 * zoom) < 1e-6; },
    stroke() { if (dimensionArc) strokes.push(clip); },
    measureText() { return { width, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent }; },
    fillText(text: string) {
      if (text === g.label) {
        expect(clip).toHaveLength(0);
        labels.push(text);
      }
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  renderCadScene(ctx, 1920, 1080, doc, {
    selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, theme: 'dark', showCrosshair: false,
  });
  expect(labels).toEqual([g.label]);
  expect(strokes).toHaveLength(1);
  expect(computeDimensionGeometry(dim, doc)).toEqual(g);
  return { g, baseline, width, ascent, descent, rectangles: strokes[0] };
}

describe('DIMARC label clearance', () => {
  for (const zoom of [2, 6.370948]) {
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
