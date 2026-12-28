import { describe, expect, it } from 'vitest';
import {
  ARC_SYMBOL_ADVANCE_EM,
  ARC_SYMBOL_ARC_EM,
  computeDimensionGeometry,
  createBlankDocument,
  SEGOE_UI_CAP_EM,
  TEXT_LINE_PITCH,
  type DimensionEntity,
} from '@core/index';
import { polarPoint } from '@geom/index';
import { renderCadScene, worldToScreen } from './canvasRenderer';

type Rect = [number, number, number, number];

// Record the clip in effect at stroke time, independently of platform fonts.
function render(
  start: number, zoom: number, kind: DimensionEntity['dimType'] = 'arcLength',
  options: Pick<DimensionEntity, 'breaks' | 'textOverride'> = {},
) {
  const doc = createBlankDocument();
  // Explicit 10 mm / 6 mm fixture style matching the 10 mm mock font & geometry assertions below.
  doc.dimStyle = { ...doc.dimStyle, textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4 };
  doc.dimStyles = [{ ...doc.dimStyle }];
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
  const drawn: { x: number; y: number; s: string }[] = [];
  // Capitals are the 10 mm text height; this mock font has no measurable capitals, so Segoe UI's are used.
  const fontSize = (10 * zoom) / SEGOE_UI_CAP_EM;
  let glyphStart: number[] | null = null;
  const arrowTips: number[][] = [];
  let segments: number[][] = [];
  let cursor: number[] = [];
  const first = worldToScreen(g.dimLineStart, doc.camera, 1920, 1080);
  let brokenStroke: number[][] = [];
  const ctx = new Proxy({
    save() { stack.push(clip); },
    restore() { clip = stack.pop()!; },
    beginPath() { path = []; segments = []; dimensionArc = false; glyphStart = null; },
    moveTo(x: number, y: number) { cursor = [x, y]; },
    lineTo(x: number, y: number) { segments.push([...cursor, x, y]); cursor = [x, y]; },
    rect(...r: Rect) { path.push(r); },
    clip(rule: string) { if (rule === 'evenodd') clip = path; },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number) {
      if (Math.abs(r - 80 * zoom) < 1e-6) dimensionArc = true;
      else if (Math.abs(r - ARC_SYMBOL_ARC_EM.radius * fontSize) < 1e-4 && Math.abs(startAngle - Math.PI) < 1e-6 && Math.abs(endAngle) < 1e-6) {
        glyphStart = [x - ARC_SYMBOL_ARC_EM.cx * fontSize, y + ARC_SYMBOL_ARC_EM.cy * fontSize];
      }
    },
    stroke() {
      if (glyphStart) {
        // ⌒ is a true semicircular vector stroke on the label baseline, outside the arc clip.
        expect(clip).toHaveLength(0);
        drawn.push({ x: glyphStart[0], y: glyphStart[1], s: '⌒' });
        return;
      }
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
    fillText(text: string, x: number, y: number) {
      // No platform font is asked for the arc symbol, so it can never become tofu.
      expect(text).not.toContain('⌒');
      const runs = g.label.split('\n').flatMap(row => row.split('⌒')).filter(Boolean);
      if (runs.includes(text)) {
        expect(clip).toHaveLength(0);
        drawn.push({ x, y, s: text });
      }
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  renderCadScene(ctx, 1920, 1080, doc, {
    selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, theme: 'dark', showCrosshair: false,
  });
  const offsets = [...new Set(drawn.map(d => Math.round(d.y * 1e6) / 1e6))].sort((a, b) => a - b);
  const labels = offsets.map(y => drawn.filter(d => Math.abs(d.y - y) < 1e-6)
    .sort((a, b) => a.x - b.x).map(d => d.s).join(''));
  expect(labels).toEqual(g.label.split('\n'));
  expect(stack).toHaveLength(0);
  expect(strokes).toHaveLength(1);
  expect(computeDimensionGeometry(dim, doc)).toEqual(g);
  // Composite row: vector ⌒ (ARC_SYMBOL_ADVANCE_EM) followed by the font run.
  const rowWidth = (row: string) => (row.includes('⌒') ? ARC_SYMBOL_ADVANCE_EM * fontSize : 0) + (row.replace('⌒', '') ? width : 0);
  return { g, baseline, width, ascent, descent, rectangles: strokes[0], offsets, brokenStroke, arrowTips, drawn, fontSize, rowWidth };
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
      expect(offsets[0]).toBeCloseTo(-10 * zoom * TEXT_LINE_PITCH);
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

    it.each([0, 45, 90, 135, 180, 225, 270, 315])(`keeps the full label clear at %i degrees and ${zoom} px/mm`, degrees => {
      const start = degrees * Math.PI / 180;
      const { g, baseline, ascent, descent, rectangles, drawn, fontSize, rowWidth } = render(start, zoom);
      expect(g.label).toBe('⌒94.25');
      expect(g.value).toBeCloseTo(30 * Math.PI, 10);
      expect(g.arc!.radius).toBeCloseTo(80, 10);
      // Radial placement keeps the label outside dimR at every orientation (86.5 at top 90°, wider radially on sides/bottom).
      expect(Math.hypot(g.textPoint.x - g.arc!.center.x, g.textPoint.y - g.arc!.center.y)).toBeGreaterThanOrEqual(86.5 - 1e-6);
      // The symbol sits left of the number, both centred as one row.
      const [symbol, number] = drawn;
      expect(symbol.s).toBe('⌒');
      expect(number.s).toBe('94.25');
      expect(number.x - symbol.x).toBeCloseTo(ARC_SYMBOL_ADVANCE_EM * fontSize, 8);
      expect(symbol.x).toBeCloseTo(-rowWidth('⌒94.25') / 2, 8);
      const half = rowWidth('⌒94.25') / 2;
      const visible = (x: number, y: number) => !rectangles.length ||
        rectangles.filter(([l, t, w, h]) => x >= l && x <= l + w && y >= t && y <= t + h).length % 2 === 1;
      for (let i = 0; i <= 900; i++) {
        const a = start + i * Math.PI / 1800;
        const x = 960 + 80 * zoom * Math.cos(a);
        const y = 540 - 80 * zoom * Math.sin(a);
        const nearLabel = Math.abs(x - baseline.x) <= half + 1 &&
          y >= baseline.y - ascent - 1 && y <= baseline.y + descent + 1;
        if (nearLabel || i === 0 || i === 900) expect(visible(x, y)).toBe(!nearLabel);
      }
    });
  }

  it('leaves angular dimensions alone', () => {
    expect(render(0, 2, 'angular').rectangles).toHaveLength(0);
  });
});

// A DIMARC exported to DXF/DWG comes back as a TEXT entity "⌒94.25" (#176).
describe('TEXT entity with the arc-length symbol', () => {
  it.each(['left', 'center', 'right'] as const)('strokes ⌒ instead of asking a font for it (%s)', align => {
    const doc = createBlankDocument();
    doc.entities = [{
      id: 't', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      position: { x: 0, y: 0 }, text: '⌒94.25', height: 10, rotation: 0, align,
    }];
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.settings.gridVisible = false;
    const fontSize = (10 * 2) / SEGOE_UI_CAP_EM;
    const width = 40;
    const texts: { s: string; x: number }[] = [];
    const glyphs: number[] = [];
    let cursor: number[] = [];
    let glyph: number[] | null = null;
    const ctx = new Proxy({
      beginPath() { glyph = null; },
      arc(x: number, _y: number, r: number) {
        if (Math.abs(r - ARC_SYMBOL_ARC_EM.radius * fontSize) < 1e-4) {
          glyph = [x - ARC_SYMBOL_ARC_EM.cx * fontSize];
        }
      },
      stroke() { if (glyph) glyphs.push(glyph[0]); },
      measureText() { return { width }; },
      fillText(s: string, x: number) { if (s.includes('94')) texts.push({ s, x }); },
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
    renderCadScene(ctx, 1920, 1080, doc, {
      selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
      rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
      basePoint: null, activeCommand: null, theme: 'dark', showCrosshair: false,
    });
    expect(texts).toEqual([{ s: '94.25', x: expect.any(Number) }]);
    expect(glyphs).toHaveLength(1);
    const total = ARC_SYMBOL_ADVANCE_EM * fontSize + width;
    const left = align === 'left' ? 0 : align === 'center' ? -total / 2 : -total;
    expect(glyphs[0]).toBeCloseTo(left, 8);
    expect(texts[0].x).toBeCloseTo(left + ARC_SYMBOL_ADVANCE_EM * fontSize, 8);
  });
});
