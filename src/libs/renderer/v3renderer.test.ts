import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BULK_SELECTION_DRAW_THRESHOLD, renderCadOverlay, renderCadScene, renderPaperSpaceLayout, renderPlotPreview } from './canvasRenderer';
import { SEGOE_UI_CAP_EM } from '../core/textMetrics';
import { STANDARD_SYMBOL_LIBRARY } from '../core/symbolLibrary';
import { closestPointOnSegment, type Point2D } from '@geom/index';
import { createSheetSetProject, generateSheetSetTocTable } from '../export/sheetSetOps';
import { screenInkColor } from '../core/colors';
import {
  ArcTextEntity,
  CadDocument,
  CadEntity,
  createBlankDocument,
  getLayer,
  makeBaseProps,
  computeDimensionGeometry,
  computeDimensionTicks,
  dimensionStrokeSegments,
  DimensionEntity,
  GdtSymbol,
  GradientEntity,
  GradientStyle,
  LineEntity,
  ParametricConstraint,
  RegionEntity,
  SplineEntity,
  ToleranceEntity,
  TraceOverlay,
  XrefEntity,
} from '@core/index';
import {
  applyClipPolygon,
  drawPdfClipBoundary,
  drawArcTextEntity,
  drawCompareOverlay,
  drawConstraintBadges,
  drawDimensionExtras,
  drawDynamicBlockGrips,
  drawGradientEntity,
  drawIsometricGrid,
  drawQuickMeasureOverlay,
  drawRegionEntity,
  drawSelectionLassoOrFence,
  drawSplineControlPolygon,
  drawToleranceEntity,
  drawTraceBannerAndOverlay,
  drawXrefFrame,
} from './advancedDraw';

// ---------- MOCK CONTEXT ----------

interface Call {
  name: string;
  args: any[];
  /** Style snapshot at call time */
  state: Record<string, any>;
}

const INITIAL_STATE = {
  fillStyle: '#000000' as any,
  strokeStyle: '#000000' as any,
  lineWidth: 1,
  globalAlpha: 1,
  lineCap: 'butt',
  lineJoin: 'miter',
  font: '10px sans-serif',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  shadowBlur: 0,
  dash: [] as number[],
};

const METHODS = [
  'beginPath', 'moveTo', 'lineTo', 'closePath', 'arc', 'arcTo', 'stroke', 'fill', 'clip', 'rect',
  'fillRect', 'strokeRect', 'roundRect', 'fillText', 'strokeText', 'translate', 'rotate', 'scale',
] as const;

/** Records calls, keeps a genuine save/restore state stack, and rejects non-finite coordinates. */
class RecorderCtx {
  calls: Call[] = [];
  stops: { offset: number; color: string }[] = [];
  state: Record<string, any> = { ...INITIAL_STATE };
  private stack: Record<string, any>[] = [];
  underflow = false;

  constructor() {
    for (const key of Object.keys(INITIAL_STATE)) {
      if (key === 'dash') continue;
      Object.defineProperty(this, key, {
        get: () => this.state[key],
        set: (v) => {
          this.state[key] = v;
        },
      });
    }
    for (const m of METHODS) (this as any)[m] = (...args: any[]) => this.record(m, args);
  }

  private record(name: string, args: any[]): void {
    for (const a of args) {
      if (typeof a === 'number' && !Number.isFinite(a)) throw new TypeError(`${name}: non-finite argument`);
    }
    this.calls.push({ name, args, state: { ...this.state } });
  }

  get depth(): number {
    return this.stack.length;
  }
  save(): void {
    this.record('save', []);
    this.stack.push({ ...this.state });
  }
  restore(): void {
    this.record('restore', []);
    const s = this.stack.pop();
    if (s) this.state = s;
    else this.underflow = true;
  }
  setLineDash(d: number[]): void {
    this.record('setLineDash', [d]);
    this.state.dash = [...d];
  }
  measureText(t: string): { width: number } {
    const px = parseFloat(/([\d.]+)px/.exec(this.state.font)?.[1] ?? '10');
    return { width: Array.from(t).length * px * 0.6 };
  }
  private gradient(name: string, args: number[]) {
    this.record(name, args);
    return {
      kind: name,
      addColorStop: (offset: number, color: string) => {
        if (color === 'BYLAYER') throw new SyntaxError('bad color');
        this.stops.push({ offset, color });
      },
    };
  }
  createLinearGradient(...args: number[]) {
    return this.gradient('createLinearGradient', args);
  }
  createRadialGradient(...args: number[]) {
    return this.gradient('createRadialGradient', args);
  }

  named(name: string): Call[] {
    return this.calls.filter((c) => c.name === name);
  }
  count(name: string): number {
    return this.named(name).length;
  }
  texts(): string[] {
    return this.named('fillText').map((c) => c.args[0]);
  }
}

let rec: RecorderCtx;
let ctx: CanvasRenderingContext2D;

function resetCtx(): void {
  rec = new RecorderCtx();
  ctx = rec as unknown as CanvasRenderingContext2D;
}

beforeEach(resetCtx);

describe('Active entity highlight', () => {
  it.each([true, false])('keeps the path visible with hideActiveHighlightBox=%s', (hideActiveHighlightBox) => {
    const doc = createBlankDocument();
    doc.camera = { x: 0, y: 0, zoom: 1 };
    const line = {
      ...makeBaseProps(doc), type: 'polyline' as const, closed: false,
      vertices: [{ x: 40, y: 0 }, { x: 40, y: 30 }, { x: -40, y: 30 }, { x: -40, y: -30 }],
    };
    doc.entities.push(line);
    renderCadOverlay(ctx, 320, 200, doc, {
      theme: 'dark', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null,
      previewEntities: [], rubberBands: [], selectionBox: null, cursorScreen: null, cursorWorld: null,
      basePoint: null, activeCommand: null, showCrosshair: false, snap: null,
      uxOverlay: {
        highlightIds: new Set([line.id]), activeHighlightId: line.id,
        ...(hideActiveHighlightBox && { hideActiveHighlightBox }),
      },
    });
    expect(rec.named('stroke').some(c => c.state.strokeStyle === '#fbbf24')).toBe(true);
    expect(rec.named('strokeRect').filter(c => c.state.strokeStyle === '#fbbf24'))
      .toHaveLength(hideActiveHighlightBox ? 0 : 1);
  });
});

describe('SHEETSET index on the model canvas', () => {
  it.each([
    ['dark', '#111122', 'BYLAYER', false, screenInkColor('#111122', 'dark')],
    ['light', '#111122', 'BYLAYER', false, '#111122'],
    ['dark', '#111122', 'BYLAYER', true, '#60a5fa'],
    ['dark', '#36bc87', 'BYLAYER', false, '#36bc87'],
    // sort-paa-moerkt-01: an object's own near-black colour (e.g. from SVG or PDF) is shown visibly too.
    ['dark', '#111122', '#101020', false, screenInkColor('#101020', 'dark')],
  ] as const)('renders %s layer %s with %s (selected %s)', (theme, ink, color, selected, expected) => {
    const doc = createBlankDocument('Frame', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.layers[0].color = ink;
    const project = createSheetSetProject('Plans', [{ fileName: 'Frame.f2d', doc }]);
    const index = generateSheetSetTocTable(doc, project);
    expect(index.color).toBe('BYLAYER');
    index.color = color;
    doc.entities.push(index);
    renderCadScene(ctx, 800, 600, doc, {
      theme, selectedIds: new Set(selected ? [index.id] : []),
      hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
      rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
      basePoint: null, activeCommand: null, showCrosshair: false,
    });
    const header = rec.named('fillText').find(call => call.args[0] === 'SHEET NO.');
    expect(header?.state.fillStyle).toBe(expected);
    expect(header?.state.strokeStyle).toBe(expected);
    expect(index.color).toBe(color);
    expect(doc.layers[0].color).toBe(ink);
  });
});

describe('Polar center and object snap labels', () => {
  it.each([[160, 100], [5, 5], [315, 27], [315, 28], [315, 195]])('keeps both labels visible at %i,%i', (x, y) => {
    const doc = createBlankDocument();
    doc.camera = { x: 0, y: 0, zoom: 1 };
    const point = { x: x - 160, y: 100 - y };
    renderCadOverlay(ctx, 320, 200, doc, {
      theme: 'dark', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null,
      previewEntities: [], rubberBands: [], selectionBox: null, cursorScreen: { x, y }, cursorWorld: point,
      basePoint: null, activeCommand: 'UX_PICK', showCrosshair: true,
      snap: { kind: 'quadrant', point, label: 'Quadrant', guides: [] },
      uxOverlay: { markers: [{ kind: 'match', point, label: 'Center', stackWithSnap: true }] },
    });
    const center = rec.named('strokeRect').find(c => c.args[3] === 18)!.args;
    const snap = rec.named('roundRect').find(c => c.args[3] === 17)!.args;
    for (const [left, top, w, h] of [center, snap]) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(left + w).toBeLessThanOrEqual(320);
      expect(top + h).toBeLessThanOrEqual(200);
    }
    expect(Math.max(center[1] - snap[1] - snap[3], snap[1] - center[1] - center[3])).toBeGreaterThanOrEqual(5);
  });
});

/** Run a draw call and assert it neither throws, nor leaks any canvas state. */
function run(draw: () => unknown): void {
  const before = { ...rec.state };
  expect(draw).not.toThrow();
  expect(rec.underflow).toBe(false);
  expect(rec.depth).toBe(0);
  expect(rec.count('save')).toBe(rec.count('restore'));
  expect(rec.state).toEqual(before);
}

// ---------- FIXTURES ----------

const ZOOM = 2;
const toScreen = (p: Point2D): Point2D => ({ x: 400 + p.x * ZOOM, y: 300 - p.y * ZOOM });
const NAN = { x: NaN, y: NaN };

const base = (id = 'e1') => ({
  id,
  layer: '0',
  color: 'BYLAYER' as const,
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
});
const square = (s: number, o = 0): Point2D[] => [
  { x: o, y: o },
  { x: o + s, y: o },
  { x: o + s, y: o + s },
  { x: o, y: o + s },
];
const line = (id: string, p1: Point2D, p2: Point2D): LineEntity => ({ ...base(id), type: 'line', p1, p2 });

describe('Dark Model Space layer contrast (BEDIT & inserted blocks)', () => {
  it.each(['line', 'circle'] as const)('shows a %s on a dark layer without recoloring the document', type => {
    const doc = createBlankDocument('Frame', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.layers[0].color = '#111122';
    const entity: CadEntity = type === 'line'
      ? line('added', { x: -40, y: -30 }, { x: 40, y: 30 })
      : { ...base('added'), type: 'circle', center: { x: 0, y: 0 }, radius: 40 };
    doc.entities.push(entity);
    const draw = (scene: CadDocument, theme: 'dark' | 'light' = 'dark') => {
      resetCtx();
      renderCadScene(ctx, 800, 600, scene, {
        theme, selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null,
        previewEntities: [], rubberBands: [], selectionBox: null, snap: null, cursorScreen: null,
        cursorWorld: null, basePoint: null, activeCommand: null, showCrosshair: false,
      });
      return rec.named('stroke').map(call => call.state.strokeStyle);
    };
    const shown = screenInkColor('#111122', 'dark');
    expect(draw(doc)).toContain(shown);
    expect(draw(doc)).not.toContain('#111122');
    expect(draw(doc, 'light')).toContain('#111122');
    expect(doc.layers[0].color).toBe('#111122');
    expect(entity.color).toBe('BYLAYER');
    // sort-paa-moerkt-01: an explicit near-black colour is shown visibly as well, in its own (distinct) shade.
    entity.color = '#101020';
    expect(draw(doc)).toContain(screenInkColor('#101020', 'dark'));
    expect(draw(doc)).not.toContain('#101020');
    expect(screenInkColor('#101020', 'dark')).not.toBe(shown);
    expect(entity.color).toBe('#101020');
  });

  it('shows BYLAYER and BYBLOCK geometry inside inserted blocks after BSAVE in dark Model Space while keeping explicit colors and light/saved colors intact', () => {
    const doc = createBlankDocument('Frame', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.layers[0].color = '#111122';
    doc.blocks['CROSS'] = {
      name: 'CROSS',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...line('c1', { x: -10, y: -10 }, { x: 10, y: 10 }), color: '#ff4444' },
        { ...line('c2', { x: -10, y: 10 }, { x: 10, y: -10 }), color: '#ff4444' },
        line('added-line', { x: -12, y: 4 }, { x: 12, y: 4 }),
        { ...base('added-circle'), type: 'circle', center: { x: 0, y: 0 }, radius: 6 },
        { ...line('added-byblock', { x: -5, y: -6 }, { x: 5, y: -6 }), color: 'BYBLOCK' },
      ],
    };
    doc.entities.push(
      { ...base('ins-1'), type: 'insert', blockName: 'CROSS', position: { x: -30, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      { ...base('ins-2'), type: 'insert', blockName: 'CROSS', position: { x: 30, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    );
    const draw = (scene: CadDocument, theme: 'dark' | 'light' = 'dark') => {
      resetCtx();
      renderCadScene(ctx, 800, 600, scene, {
        theme, selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null,
        previewEntities: [], rubberBands: [], selectionBox: null, snap: null, cursorScreen: null,
        cursorWorld: null, basePoint: null, activeCommand: null, showCrosshair: false,
      });
      return rec.named('stroke').map(call => call.state.strokeStyle);
    };
    const darkStrokes = draw(doc, 'dark');
    expect(darkStrokes).toContain(screenInkColor('#111122', 'dark'));
    expect(darkStrokes).toContain('#ff4444');
    expect(darkStrokes).not.toContain('#111122');

    // Light theme & raw document preserve original #111122 layer color
    const lightStrokes = draw(doc, 'light');
    expect(lightStrokes).toContain('#111122');
    expect(lightStrokes).toContain('#ff4444');
    expect(doc.layers[0].color).toBe('#111122');
  });

  it('keeps colours that are already visible unchanged', () => {
    expect(screenInkColor('#36bc87', 'dark')).toBe('#36bc87');
    expect(screenInkColor('#ff4444', 'dark')).toBe('#ff4444');
    expect(screenInkColor('#111122', 'light')).toBe('#111122');
  });
});

// ---------- 1. GRADIENT ----------

describe('drawGradientEntity', () => {
  const make = (gradientStyle: GradientStyle, over: Partial<GradientEntity> = {}): GradientEntity => ({
    ...base(),
    type: 'gradient',
    loops: [square(100), square(20, 40)],
    color1: '#ff0000',
    color2: '#0000ff',
    gradientStyle,
    angle: 0,
    ...over,
  });

  it('linear: two stops along the X extent, clipped even-odd through both loops', () => {
    run(() => drawGradientEntity(ctx, make('linear'), toScreen, ZOOM, false, false));
    const [x0, y0, x1, y1] = rec.named('createLinearGradient')[0].args;
    expect([x0, x1]).toEqual([400, 600]);
    expect(y0).toBeCloseTo(y1);
    expect(rec.stops).toEqual([{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]);
    expect(rec.named('clip')[0].args).toEqual(['evenodd']);
    expect(rec.count('closePath')).toBe(2);
    expect(rec.count('fillRect')).toBe(1);
    expect(rec.count('stroke')).toBe(0);
  });

  it('rotates CCW in world space: 90° runs bottom-to-top on screen', () => {
    run(() => drawGradientEntity(ctx, make('linear', { angle: 90 }), toScreen, ZOOM, false, false));
    const [x0, y0, x1, y1] = rec.named('createLinearGradient')[0].args;
    expect(x0).toBeCloseTo(x1);
    expect(y0).toBeCloseTo(300);
    expect(y1).toBeCloseTo(100);
  });

  it('cylindrical is a mirrored linear gradient', () => {
    run(() => drawGradientEntity(ctx, make('cylindrical'), toScreen, ZOOM, false, false));
    expect(rec.stops.map((s) => [s.offset, s.color])).toEqual([[0, '#ff0000'], [0.5, '#0000ff'], [1, '#ff0000']]);
  });

  it('radial is concentric; spherical shifts its focus along the angle', () => {
    run(() => drawGradientEntity(ctx, make('radial'), toScreen, ZOOM, false, false));
    run(() => drawGradientEntity(ctx, make('spherical', { angle: 90 }), toScreen, ZOOM, false, false));
    const [radial, spherical] = rec.named('createRadialGradient').map((c) => c.args);
    expect(radial.slice(0, 2)).toEqual(radial.slice(3, 5));
    expect(spherical[0]).toBeCloseTo(spherical[3]);
    expect(spherical[1]).toBeLessThan(spherical[4]);
    // Focus must stay inside the outer circle or the canvas paints a cone.
    expect(Math.abs(spherical[1] - spherical[4])).toBeLessThan(spherical[5]);
  });

  it('multiplies opacity into the caller alpha and outlines selection/hover', () => {
    rec.state.globalAlpha = 0.5;
    run(() => drawGradientEntity(ctx, make('linear', { opacity: 0.5 }), toScreen, ZOOM, true, false));
    expect(rec.named('fillRect')[0].state.globalAlpha).toBeCloseTo(0.25);
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#60a5fa', dash: [7, 4], globalAlpha: 0.5 });
    run(() => drawGradientEntity(ctx, make('linear'), toScreen, ZOOM, false, true));
    expect(rec.named('stroke')[1].state).toMatchObject({ strokeStyle: '#38bdf8', dash: [] });
  });

  it('survives invalid colors, degenerate loops and NaN', () => {
    run(() => drawGradientEntity(ctx, make('linear', { color1: 'BYLAYER' }), toScreen, ZOOM, false, false));
    expect(rec.stops[0].color).toBe('#808080');
    run(() => drawGradientEntity(ctx, make('radial', { loops: [] }), toScreen, ZOOM, true, true));
    run(() => drawGradientEntity(ctx, make('radial', { loops: [[NAN, NAN, NAN]] }), toScreen, ZOOM, true, true));
    run(() => drawGradientEntity(ctx, make('linear', { angle: NaN }), toScreen, ZOOM, true, true));
  });

  it('still paints the valid loops when another loop is corrupt', () => {
    run(() => drawGradientEntity(ctx, make('linear', { loops: [square(100), [NAN, NAN, NAN]] }), toScreen, ZOOM, false, false));
    expect(rec.count('fillRect')).toBe(1);
  });
});

// ---------- 2. REGION ----------

describe('drawRegionEntity', () => {
  const region: RegionEntity = { ...base(), type: 'region', loops: [square(100), square(20, 40)] };

  it('tints even-odd at 0.16 and strokes a full-alpha perimeter', () => {
    run(() => drawRegionEntity(ctx, region, toScreen, '#abcdef', false, false));
    const fill = rec.named('fill')[0];
    expect(fill.args).toEqual(['evenodd']);
    expect(fill.state).toMatchObject({ fillStyle: '#abcdef', globalAlpha: 0.16 });
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#abcdef', globalAlpha: 1 });
  });

  it('keeps BYLAYER line width, and honors custom opacity, hover and selection', () => {
    rec.state.lineWidth = 5;
    run(() => drawRegionEntity(ctx, { ...region, fillOpacity: 0.4 }, toScreen, '#fff', false, false));
    expect(rec.named('fill')[0].state.globalAlpha).toBe(0.4);
    expect(rec.named('stroke')[0].state.lineWidth).toBe(5);
    rec.state.lineWidth = 1;
    run(() => drawRegionEntity(ctx, region, toScreen, '#fff', true, false));
    expect(rec.named('stroke')[1].state).toMatchObject({ dash: [7, 4], lineWidth: 2.3 });
    run(() => drawRegionEntity(ctx, region, toScreen, '#fff', false, true));
    expect(rec.named('stroke')[2].state.lineWidth).toBe(2.25);
  });

  it('draws nothing for degenerate loops', () => {
    run(() => drawRegionEntity(ctx, { ...region, loops: [[{ x: 0, y: 0 }]] }, toScreen, '#fff', true, true));
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------- 3. TOLERANCE ----------

describe('drawToleranceEntity', () => {
  const tol: ToleranceEntity = {
    ...base(),
    type: 'tolerance',
    position: { x: 0, y: 0 },
    height: 10,
    symbol: 'position',
    diameterSymbol: true,
    toleranceValue: '0.05',
    materialCondition: 'M',
    datum1: 'A',
    datum2: 'B',
    datum3: 'C',
  };

  it('draws [ symbol | Ø0.05 Ⓜ | A | B | C ] left-to-right in a frame two heights tall', () => {
    run(() => drawToleranceEntity(ctx, tol, toScreen, ZOOM, '#fff', false));
    expect(rec.texts()).toEqual(['Ø0.05', 'M', 'A', 'B', 'C']);
    const xs = rec.named('fillText').map((c) => c.args[1]);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    const [x, y, w, h] = rec.named('strokeRect')[0].args;
    expect([x, y, h]).toEqual([400, 260, 40]);
    expect(Math.max(...xs)).toBeLessThan(x + w);
    // Position symbol circle + modifier circle
    expect(rec.count('arc')).toBe(2);
    // 4 full-height cell dividers
    const dividers = rec.calls.filter(
      (c, i) => c.name === 'lineTo' && c.args[1] === 300 && rec.calls[i - 1].args[1] === 260,
    );
    expect(dividers).toHaveLength(4);
  });

  it('omits empty modifier and datum cells, and scales with zoom', () => {
    const bare: ToleranceEntity = {
      ...tol,
      symbol: 'flatness',
      diameterSymbol: false,
      materialCondition: '',
      datum1: ' ',
      datum2: undefined,
      datum3: undefined,
    };
    run(() => drawToleranceEntity(ctx, bare, toScreen, 2, '#fff', false));
    run(() => drawToleranceEntity(ctx, bare, toScreen, 4, '#fff', false));
    expect(rec.texts()).toEqual(['0.05', '0.05']);
    const [a, b] = rec.named('strokeRect').map((c) => c.args);
    expect(b[2]).toBeCloseTo(a[2] * 2);
    expect(b[3]).toBeCloseTo(a[3] * 2);
  });

  it('renders a distinct vector for all 14 characteristics', () => {
    const symbols: GdtSymbol[] = [
      'position', 'perpendicularity', 'parallelism', 'concentricity', 'flatness', 'straightness', 'circularity',
      'cylindricity', 'profileLine', 'profileSurface', 'angularity', 'runout', 'totalRunout', 'symmetry',
    ];
    const signatures = symbols.map((symbol) => {
      resetCtx();
      run(() => drawToleranceEntity(ctx, { ...tol, symbol }, toScreen, ZOOM, '#fff', false));
      return JSON.stringify(rec.calls.map((c) => [c.name, c.args]));
    });
    expect(new Set(signatures).size).toBe(14);
  });

  it('adds a dashed selection box, degrades when tiny, and ignores NaN', () => {
    run(() => drawToleranceEntity(ctx, tol, toScreen, ZOOM, '#fff', true));
    expect(rec.named('strokeRect')[1].state.dash).toEqual([6, 4]);
    const texts = rec.count('fillText');
    run(() => drawToleranceEntity(ctx, tol, toScreen, 0.1, '#fff', false));
    run(() => drawToleranceEntity(ctx, { ...tol, position: NAN }, toScreen, ZOOM, '#fff', false));
    run(() => drawToleranceEntity(ctx, tol, toScreen, 0, '#fff', false));
    expect(rec.count('fillText')).toBe(texts);
  });
});

// ---------- 4. ARC TEXT ----------

describe('drawArcTextEntity', () => {
  const make = (over: Partial<ArcTextEntity> = {}): ArcTextEntity => ({
    ...base(),
    type: 'arctext',
    center: { x: 0, y: 0 },
    radius: 100,
    startAngle: Math.PI / 4,
    endAngle: (3 * Math.PI) / 4,
    text: 'ABC',
    height: 10,
    side: 'convex',
    ...over,
  });
  const positions = () => rec.named('translate').map((c) => ({ x: c.args[0], y: c.args[1] }));
  const rotations = () => rec.named('rotate').map((c) => c.args[0] as number);
  const radiusOf = (p: Point2D) => Math.hypot(p.x - 400, p.y - 300) / ZOOM;

  it('convex: reads left-to-right over the top, upright at the crown, tangent elsewhere', () => {
    run(() => drawArcTextEntity(ctx, make(), toScreen, ZOOM, '#fff'));
    expect(rec.texts()).toEqual(['A', 'B', 'C']);
    const [a, b, c] = positions();
    expect(a.x).toBeLessThan(b.x);
    expect(b.x).toBeLessThan(c.x);
    expect(b.x).toBeCloseTo(400);
    for (const p of [a, b, c]) expect(radiusOf(p)).toBeCloseTo(100);
    const [ra, rb, rc] = rotations();
    expect(rb).toBeCloseTo(0);
    expect(ra).toBeLessThan(0); // climbing on the left
    expect(rc).toBeCloseTo(-ra);
    // Rotation is exactly perpendicular to the radius
    const radial = { x: a.x - 400, y: a.y - 300 };
    expect(radial.x * Math.cos(ra) + radial.y * Math.sin(ra)).toBeCloseTo(0);
  });

  it('concave: reads left-to-right and upright in the bottom of a bowl', () => {
    const e = make({
      side: 'concave',
      startAngle: (5 * Math.PI) / 4,
      endAngle: (7 * Math.PI) / 4,
      offsetFromArc: 5,
    });
    run(() => drawArcTextEntity(ctx, e, toScreen, ZOOM, '#fff'));
    const [a, b, c] = positions();
    expect(a.x).toBeLessThan(b.x);
    expect(b.x).toBeLessThan(c.x);
    expect(b.y).toBeGreaterThan(300);
    expect(rotations()[1]).toBeCloseTo(0);
    expect(radiusOf(b)).toBeCloseTo(95); // offset goes inward
  });

  it('applies outward offset, wraps through 0°, centers one glyph, skips spaces', () => {
    run(() => drawArcTextEntity(ctx, make({ offsetFromArc: 8, text: 'X' }), toScreen, ZOOM, '#fff'));
    expect(radiusOf(positions()[0])).toBeCloseTo(108);
    expect(positions()[0].x).toBeCloseTo(400);
    const wrap = make({ text: 'Y', startAngle: -Math.PI / 4, endAngle: Math.PI / 4 });
    run(() => drawArcTextEntity(ctx, wrap, toScreen, ZOOM, '#fff'));
    expect(positions()[1].y).toBeCloseTo(300);
    expect(rotations()[1]).toBeCloseTo(Math.PI / 2);
    run(() => drawArcTextEntity(ctx, make({ text: 'A B' }), toScreen, ZOOM, '#fff'));
    expect(rec.texts()).toEqual(['X', 'Y', 'A', 'B']);
  });

  it('keeps surrogate pairs whole and ignores degenerate input', () => {
    run(() => drawArcTextEntity(ctx, make({ text: '𝔸' }), toScreen, ZOOM, '#fff'));
    expect(rec.texts()).toEqual(['𝔸']);
    run(() => drawArcTextEntity(ctx, make({ text: '' }), toScreen, ZOOM, '#fff'));
    run(() => drawArcTextEntity(ctx, make({ radius: 0 }), toScreen, ZOOM, '#fff'));
    run(() => drawArcTextEntity(ctx, make({ center: NAN }), toScreen, ZOOM, '#fff'));
    run(() => drawArcTextEntity(ctx, make(), toScreen, 0.01, '#fff'));
    expect(rec.count('fillText')).toBe(1);
  });
});

// ---------- 5. XREF ----------

describe('drawXrefFrame / applyClipPolygon', () => {
  const make = (over: Partial<XrefEntity> = {}): XrefEntity => ({
    ...base(),
    type: 'xref',
    name: 'SITE',
    fileName: 'site.dwg',
    position: { x: 10, y: 0 },
    scaleX: 2,
    scaleY: 1,
    rotation: Math.PI / 2,
    opacity: 1,
    loaded: true,
    entities: [line('c', { x: 0, y: 0 }, { x: 50, y: 40 })],
    ...over,
  });

  it('frames content extents after scale, rotation and translation', () => {
    run(() => drawXrefFrame(ctx, make(), toScreen, '#ccc', false, false));
    const path = rec.calls.filter((c) => c.name === 'moveTo' || c.name === 'lineTo').slice(0, 4).map((c) => c.args);
    // local (50,0) → scaled (100,0) → rotated (0,100) → moved (10,100) → screen (420,100)
    expect(path[1][0]).toBeCloseTo(420);
    expect(path[1][1]).toBeCloseTo(100);
    expect(path[2][0]).toBeCloseTo(340);
    expect(rec.texts()).toEqual(['XREF: SITE']);
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#ccc', globalAlpha: 0.5 });
  });

  it('uses the world clip polygon, highlights selection, and flags unloaded refs', () => {
    run(() => drawXrefFrame(ctx, make({ clipPolygon: square(60) }), toScreen, '#ccc', true, false));
    expect(rec.named('moveTo')[0].args).toEqual([400, 300]);
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#60a5fa', globalAlpha: 1 });
    run(() => drawXrefFrame(ctx, make({ loaded: false, entities: [] }), toScreen, '#ccc', false, false));
    expect(rec.texts()[1]).toContain('(unloaded)');
    run(() => drawXrefFrame(ctx, make({ entities: [], position: NAN }), toScreen, '#ccc', false, true));
  });

  it('hides the badge on tiny frames until hovered', () => {
    const tiny = make({ clipPolygon: square(5) });
    run(() => drawXrefFrame(ctx, tiny, toScreen, '#ccc', false, false));
    expect(rec.texts()).toHaveLength(0);
    run(() => drawXrefFrame(ctx, tiny, toScreen, '#ccc', false, true));
    expect(rec.texts()).toHaveLength(1);
  });

  it('refreshes an unloaded XREF frame when a block inside it changes via BSAVE', () => {
    const doc = createBlankDocument('mm');
    doc.blocks.PART = {
      name: 'PART',
      basePoint: { x: 0, y: 0 },
      entities: [line('b1', { x: 0, y: 0 }, { x: 20, y: 10 })],
    };
    const xr = make({
      loaded: false,
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      entities: [{ ...base(), id: 'xi', type: 'insert', blockName: 'PART', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    });
    run(() => drawXrefFrame(ctx, xr, toScreen, '#ccc', false, false, doc));
    const beforePath = rec.calls.filter((c) => c.name === 'moveTo' || c.name === 'lineTo').slice(0, 4).map((c) => c.args);
    const updatedDoc: CadDocument = {
      ...doc,
      blocks: {
        ...doc.blocks,
        PART: {
          name: 'PART',
          basePoint: { x: 0, y: 0 },
          entities: [line('b1', { x: 0, y: 0 }, { x: 80, y: 10 })],
        },
      },
    };
    run(() => drawXrefFrame(ctx, xr, toScreen, '#ccc', false, false, updatedDoc));
    const afterPath = rec.calls.filter((c) => c.name === 'moveTo' || c.name === 'lineTo').slice(-4).map((c) => c.args);
    // Corner 1 moves from world x=20 (screen 440) to world x=80 (screen 560).
    expect(beforePath[1][0]).toBeCloseTo(440);
    expect(afterPath[1][0]).toBeCloseTo(560);
  });

  it('applyClipPolygon clips the current state without touching the stack', () => {
    expect(applyClipPolygon(ctx, square(10), toScreen)).toBe(true);
    expect(rec.count('clip')).toBe(1);
    expect(rec.count('lineTo')).toBe(3);
    expect(rec.count('save') + rec.count('restore')).toBe(0);
    expect(applyClipPolygon(ctx, square(10).slice(0, 2), toScreen)).toBe(false);
    expect(applyClipPolygon(ctx, [NAN, NAN, NAN], toScreen)).toBe(false);
    expect(rec.count('clip')).toBe(1);
  });

  it('strokes the clip boundary within the PDF page, including a fully inset clip', () => {
    const inset = square(4).map(({ x, y }) => ({ x: x + 2, y: y + 2 }));
    run(() => drawPdfClipBoundary(ctx, square(10), inset, toScreen));
    expect(rec.count('clip')).toBe(1);
    expect(rec.count('stroke')).toBe(1);
    expect(rec.count('closePath')).toBe(2);
    const moves = rec.calls.filter(c => c.name === 'moveTo');
    const first = toScreen(inset[0]);
    expect(moves[1].args).toEqual([first.x, first.y]);
    run(() => drawPdfClipBoundary(ctx, square(10), [NAN, NAN, NAN], toScreen));
    expect(rec.count('stroke')).toBe(1);
  });
});

// ---------- 6. SPLINE CV ----------

describe('drawSplineControlPolygon', () => {
  const spline: SplineEntity = { ...base(), type: 'spline', points: square(50), closed: false, mode: 'cv' };

  it('draws one dashed polygon plus a hollow diamond per CV', () => {
    run(() => drawSplineControlPolygon(ctx, spline, toScreen));
    const strokes = rec.named('stroke');
    expect(strokes).toHaveLength(5);
    expect(strokes[0].state.dash).toEqual([4, 4]);
    expect(strokes.slice(1).every((s) => s.state.dash.length === 0)).toBe(true);
    expect(rec.count('fill')).toBe(0);
    expect(rec.count('closePath')).toBe(4);
  });

  it('closes the polygon for closed splines and ignores fit mode / short input', () => {
    run(() => drawSplineControlPolygon(ctx, { ...spline, closed: true }, toScreen));
    expect(rec.count('closePath')).toBe(5);
    const n = rec.calls.length;
    run(() => drawSplineControlPolygon(ctx, { ...spline, mode: 'fit' }, toScreen));
    run(() => drawSplineControlPolygon(ctx, { ...spline, mode: undefined }, toScreen));
    run(() => drawSplineControlPolygon(ctx, { ...spline, points: [] }, toScreen));
    expect(rec.calls).toHaveLength(n);
  });
});

// ---------- 7. DIMENSION EXTRAS ----------

describe('drawDimensionExtras', () => {
  const make = (over: Partial<DimensionEntity> = {}): DimensionEntity => ({
    ...base(),
    type: 'dimension',
    dimType: 'linear',
    linearDir: 'horizontal',
    p1: { x: 0, y: 0 },
    p2: { x: 100, y: 0 },
    textPos: { x: 50, y: 30 },
    ...over,
  });
  const draw = (e: DimensionEntity, theme: 'dark' | 'light' = 'dark', doc?: CadDocument) =>
    run(() => drawDimensionExtras(ctx, e, toScreen, ZOOM, '#0ff', theme, doc));

  it('is a no-op on plain dimensions', () => {
    draw(make());
    expect(rec.calls).toHaveLength(0);
  });

  it('DIMBREAK leaves actual gaps without painting over crossing geometry in either theme', () => {
    const doc = createBlankDocument();
    const plain = make();
    const entity = make({ breaks: [{ x: 20, y: 31 }, { x: 1, y: 15 }] });
    const g = computeDimensionGeometry(entity, doc);
    const segments = dimensionStrokeSegments(entity, g, doc);
    for (const point of [{ x: 20, y: 30 }, { x: 0, y: 15 }]) {
      expect(Math.min(...segments.map(([a, b]) => closestPointOnSegment(point, a, b).dist))).toBeGreaterThan(0.1);
    }
    // Breaks change only strokes: the measurement and both arrowheads stay intact.
    const unbroken = computeDimensionGeometry(plain, doc);
    expect(g.label).toBe(unbroken.label);
    expect(computeDimensionTicks(entity, g, doc)).toEqual(computeDimensionTicks(plain, unbroken, doc));
    draw(entity, 'dark', doc);
    draw(entity, 'light', doc);
    expect(rec.calls).toHaveLength(0);
  });

  it('DIMBREAK follows the arc of angular dimensions', () => {
    const doc = createBlankDocument();
    const entity = make({
      dimType: 'angular',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      p3: { x: 0, y: 100 },
      textPos: { x: 50, y: 0 },
      breaks: [{ x: 35, y: 35 }],
    });
    const g = computeDimensionGeometry(entity, doc);
    const segments = dimensionStrokeSegments(entity, g, doc);
    const onArc = { x: 50 / Math.sqrt(2), y: 50 / Math.sqrt(2) };
    expect(Math.min(...segments.map(([a, b]) => closestPointOnSegment(onArc, a, b).dist))).toBeGreaterThan(0.1);
    expect(segments.some(([a]) => Math.abs(Math.hypot(a.x, a.y) - 50) < 1e-6)).toBe(true);
    draw(entity, 'dark', doc);
    expect(rec.calls).toHaveLength(0);
  });

  it('does not redraw the complete jogged radius over a break', () => {
    const doc = createBlankDocument();
    const entity = make({ dimType: 'jogged', jogPoint: { x: 20, y: 30 }, textPos: { x: 60, y: 10 }, breaks: [{ x: 90, y: 0 }] });
    const g = computeDimensionGeometry(entity, doc);
    expect(g.jogPath).toBeDefined();
    const segments = dimensionStrokeSegments(entity, g, doc);
    expect(Math.min(...segments.map(([a, b]) => closestPointOnSegment({ x: 90, y: 0 }, a, b).dist))).toBeGreaterThan(0.1);
    expect(computeDimensionTicks(entity, g, doc)).toHaveLength(1);
    draw(entity, 'dark', doc);
    expect(rec.named('stroke')).toHaveLength(0);
    expect(rec.named('fill')).toHaveLength(0);
  });

  it('DIMJOGGED / DIMJOGLINE draws a 4-point zig-zag centered on the projected jog point, without painting over the drawing', () => {
    // The base renderer leaves the gap open (dimensionJogLine), as PDF and SVG do: no background mask.
    draw(make({ jogPoint: { x: 25, y: 40 } }));
    expect(rec.named('stroke')).toHaveLength(1);
    expect(rec.named('stroke')[0].state.strokeStyle).toBe('#0ff');
    const zig = rec.calls.filter((c) => c.name === 'moveTo' || c.name === 'lineTo').slice(-4).map((c) => c.args);
    expect((zig[0][0] + zig[3][0]) / 2).toBeCloseTo(450);
    expect(zig[0][1]).toBeCloseTo(240);
    expect(Math.sign(zig[1][1] - 240)).toBe(-Math.sign(zig[2][1] - 240));
    draw(make({ dimType: 'jogged', textPos: { x: 80, y: 60 } }));
    expect(rec.named('stroke')).toHaveLength(2);
  });

  it('DIMJOGGED with an override center draws rim → 45° jog → override center clipped clear of the label plus an arrow', () => {
    const e = make({ dimType: 'jogged', jogPoint: { x: 20, y: 30 }, textPos: { x: 60, y: 10 } });
    draw(e);
    const segs: Array<[[number, number], [number, number]]> = [];
    for (let i = 0; i < rec.calls.length - 1; i++) {
      if (rec.calls[i].name === 'moveTo' && rec.calls[i + 1].name === 'lineTo') {
        const a = rec.calls[i].args as [number, number];
        const b = rec.calls[i + 1].args as [number, number];
        // Exclude the filled arrowhead triangle (which has a second lineTo immediately after).
        if (rec.calls[i + 2]?.name !== 'lineTo') {
          segs.push([
            [Math.round(a[0]), Math.round(a[1])],
            [Math.round(b[0]), Math.round(b[1])],
          ]);
        }
      }
    }
    // Radius along +X: rim (100,0) → (75,0) and (45,30) → override center (20,30) stay intact,
    // while the 45° jog leg breaks cleanly around the R100.00 text centered near screen (520, 280).
    expect(segs[0]).toEqual([[600, 300], [550, 300]]);
    expect(segs[segs.length - 1]).toEqual([[490, 240], [440, 240]]);
    expect(segs.length).toBeGreaterThanOrEqual(3);
    for (const [[x1, y1], [x2, y2]] of segs) {
      expect(closestPointOnSegment({ x: 520, y: 280 }, { x: x1, y: y1 }, { x: x2, y: y2 }).dist).toBeGreaterThan(6);
    }
    expect(rec.count('stroke')).toBe(segs.length);
    expect(rec.count('fill')).toBe(1);
    // Override center on the radius: zig-zag adds extra segments
    const strokesBefore = rec.count('stroke');
    draw({ ...e, jogPoint: { x: 20, y: 0 } });
    expect(rec.count('stroke') - strokesBefore).toBeGreaterThanOrEqual(5);
    expect(rec.count('fill')).toBe(2);
    draw({ ...e, p2: e.p1 });
    draw({ ...e, jogPoint: { x: 300, y: 10 } });
    draw({ ...e, jogPoint: e.p2 });
  });

  it('DIMINSPECT draws round/angular frames with label, rate and dividers', () => {
    // The frame is the shared dimensionInspectionFrame polyline, the same lines PDF and SVG draw.
    draw(make({ inspection: { shape: 'round', label: 'A1', rate: '100%' } }));
    expect(rec.texts()).toEqual(['A1', '100%']);
    expect(rec.count('stroke')).toBe(3);
    draw(make({ inspection: { shape: 'angular' } }));
    expect(rec.count('stroke')).toBe(4);
    expect(rec.count('fillText')).toBe(2);
  });

  it('uses the supplied document DimStyle', () => {
    const doc = createBlankDocument();
    doc.dimStyle = { ...doc.dimStyle, textHeight: 40 };
    draw(make({ inspection: { shape: 'round', label: 'A' } }), 'dark', doc);
    // Capitals of 40 mm at 2 px/mm; the recording canvas has no measurable capitals, so Segoe UI's are used.
    expect(rec.named('fillText')[0].state.font).toContain(`${80 / SEGOE_UI_CAP_EM}px`);
  });

  it('tolerates zero-length and non-finite dimensions', () => {
    const all: Partial<DimensionEntity> = {
      jogPoint: { x: 0, y: 0 },
      breaks: [{ x: 0, y: 0 }],
      inspection: { shape: 'round', label: 'x', rate: 'y' },
    };
    draw(make({ ...all, p2: { x: 0, y: 0 }, textPos: { x: 0, y: 0 } }));
    draw(make({ ...all, p1: NAN, p2: NAN, textPos: NAN }));
    draw(make({ ...all, dimType: 'radius' }));
    draw(make({ ...all, dimType: 'ordinate' }));
  });
});

// ---------- 8. CONSTRAINT BADGES ----------

describe('drawConstraintBadges', () => {
  let doc: CadDocument;
  const geo = (kind: ParametricConstraint['kind'], entityIds: string[]): ParametricConstraint => ({
    id: kind,
    category: 'geometric',
    kind,
    entityIds,
  });
  const draw = (zoom = ZOOM) => run(() => drawConstraintBadges(ctx, doc, toScreen, zoom));

  beforeEach(() => {
    doc = createBlankDocument();
    doc.entities = [
      line('a', { x: 0, y: 0 }, { x: 100, y: 0 }),
      line('b', { x: 0, y: 50 }, { x: 100, y: 50 }),
      { ...base('c'), type: 'circle', center: { x: 200, y: 0 }, radius: 20 },
    ];
  });

  it('draws a glyph pill for every geometric kind, on each constrained entity', () => {
    doc.constraints = [geo('parallel', ['a', 'b'])];
    draw();
    expect(rec.texts()).toEqual(['∥', '∥']);
    const kinds = [
      'horizontal', 'vertical', 'perpendicular', 'equal', 'concentric', 'fix',
      'coincident', 'collinear', 'tangent', 'smooth', 'symmetric',
    ] as const;
    doc.constraints = kinds.map((k) => geo(k, ['a']));
    draw();
    // Owner review 2026-12: at most four badges per anchor, the rest collapse into one "+N" pill (no clumping).
    expect(rec.texts().slice(2)).toEqual(['H', 'V', '⊥', '=', '+7']);
    const glyphs = kinds.map((k) => {
      resetCtx();
      doc.constraints = [geo(k, ['a'])];
      draw();
      return rec.texts()[0];
    });
    expect(glyphs.slice(0, 6)).toEqual(['H', 'V', '⊥', '=', '◎', '🔒']);
    expect(new Set(glyphs).size).toBe(11);
  });

  it('lays badges on the same entity side by side', () => {
    doc.constraints = [geo('horizontal', ['a']), geo('equal', ['a'])];
    draw();
    const [p, q] = rec.named('fillText').map((c) => c.args[1]);
    expect(q - p).toBeGreaterThanOrEqual(14);
  });

  it('formats dimensional constraints and places one badge per constraint', () => {
    const dim = (over: Partial<ParametricConstraint>): ParametricConstraint => ({
      id: 'x',
      category: 'dimensional',
      kind: 'distance',
      entityIds: ['a', 'b'],
      ...over,
    });
    doc.constraints = [
      dim({ targetValue: 50 }),
      dim({ parameterName: 'W', expression: 'H*2', targetValue: 9 }),
      dim({ kind: 'radius', entityIds: ['c'], expression: '20' }),
      dim({ kind: 'diameter', entityIds: ['c'] }),
      dim({ kind: 'angle', entityIds: ['a'], targetValue: 90 }),
    ];
    draw();
    expect(rec.texts()).toEqual(['d=50.00', 'W=H*2', 'R=20.00', 'Ø', '∠=90.00°']);
  });

  it('respects showConstraints, empty lists, missing/hidden entities and tiny geometry', () => {
    doc.constraints = [];
    draw();
    doc.constraints = undefined;
    draw();
    doc.constraints = [geo('horizontal', ['a'])];
    doc.settings.showConstraints = false;
    draw();
    doc.settings.showConstraints = undefined;
    draw(0.01);
    doc.constraints = [geo('horizontal', ['missing'])];
    draw();
    doc.constraints = [geo('horizontal', ['a'])];
    doc.layers = doc.layers.map((l) => ({ ...l, frozen: true }));
    draw();
    expect(rec.texts()).toEqual([]);
  });

  it('follows the solver index conventions for points and polyline edges', () => {
    doc.entities.push({ ...base('pl'), type: 'polyline', vertices: square(100), closed: true });
    const anchors = (c: ParametricConstraint) => {
      resetCtx();
      doc.constraints = [c];
      draw();
      // Undo the pill's vertical offset; horizontally it sits just right of the anchor
      return rec.named('fillText').map(({ args }) => ({ x: args[1], y: args[2] + 12.5 }));
    };
    const near = (p: Point2D, w: Point2D) => {
      expect(Math.abs(p.x - toScreen(w).x)).toBeLessThan(18);
      expect(p.y).toBeCloseTo(toScreen(w).y);
    };
    near(anchors({ ...geo('coincident', ['pl', 'a']), pointIndices: [2, 0] })[0], { x: 100, y: 100 });
    near(anchors({ ...geo('vertical', ['pl']), pointIndices: [1] })[0], { x: 100, y: 50 });
    near(anchors({ ...geo('vertical', ['pl']), pointIndices: [3, 0] })[0], { x: 0, y: 50 });
    near(anchors({ ...geo('parallel', ['a', 'b']), pointIndices: [0, 0] })[1], { x: 50, y: 50 });
  });

  it('anchors every supported entity type', () => {
    doc.entities = [
      { ...base('arc'), type: 'arc', center: { x: 0, y: 0 }, radius: 50, startAngle: 0, endAngle: 2, clockwise: true },
      { ...base('pl'), type: 'polyline', vertices: square(50), closed: true },
      { ...base('pl0'), type: 'polyline', vertices: [], closed: false },
      { ...base('pt'), type: 'point', position: { x: 5, y: 5 } },
      { ...base('el'), type: 'ellipse', center: { x: 0, y: 0 }, rx: 50, ry: 20, rotation: 0 },
    ];
    // Four entities × four point modes; the empty polyline has no anchor. Drawn one mode at a time so the
    // per-anchor badge cap (MAX_BADGES_PER_ANCHOR) does not fold coinciding anchors into a "+N" pill.
    let total = 0;
    for (const i of [undefined, 0, 1, 2]) {
      resetCtx();
      doc.constraints = [{ ...geo('fix', ['arc', 'pl', 'pl0', 'pt', 'el']), pointIndices: i === undefined ? undefined : [i, i, i, i, i] }];
      draw();
      total += rec.count('fillText');
    }
    expect(total).toBe(16);
  });
});

// ---------- 9. DYNAMIC BLOCK GRIPS ----------

describe('drawDynamicBlockGrips', () => {
  it('draws a distinct cyan shape for each kind, plus its label', () => {
    const kinds = ['stretch', 'flip', 'rotate', 'visibility'] as const;
    const signatures = kinds.map((kind) => {
      resetCtx();
      run(() => drawDynamicBlockGrips(ctx, [{ point: { x: 10, y: 10 }, kind, label: kind }], toScreen));
      expect(rec.named('translate')[0].args).toEqual([420, 280]);
      expect(rec.texts()).toEqual([kind]);
      expect(rec.named('fill')[0].state.fillStyle).toBe('#22d3ee');
      return JSON.stringify(rec.calls.filter((c) => ['moveTo', 'lineTo', 'arc'].includes(c.name)).map((c) => c.args));
    });
    expect(new Set(signatures).size).toBe(4);
  });

  it('handles empty lists, blank labels and non-finite points', () => {
    run(() => drawDynamicBlockGrips(ctx, [], toScreen));
    expect(rec.calls).toHaveLength(0);
    run(() =>
      drawDynamicBlockGrips(
        ctx,
        [
          { point: NAN, kind: 'flip', label: 'x' },
          { point: { x: 0, y: 0 }, kind: 'flip', label: '' },
        ],
        toScreen,
      ),
    );
    expect(rec.count('fillText')).toBe(0);
    expect(rec.count('fill')).toBe(1);
  });
});

describe('dynamic grip labels on a selected door', () => {
  it('draws the grip names through the overlay label function (UI language)', () => {
    const door = STANDARD_SYMBOL_LIBRARY.find((item) => item.id === 'DOOR-SINGLE-90')!;
    const doc = createBlankDocument();
    doc.camera = { x: 0, y: 0, zoom: 1 };
    doc.blocks[door.block.name] = door.block;
    doc.entities.push({ ...base('door'), type: 'insert', blockName: door.block.name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    const overlay = (gripLabel?: (name: string) => string) => {
      resetCtx();
      renderCadOverlay(ctx, 320, 200, doc, {
        theme: 'dark', selectedIds: new Set(['door']), hoveredId: null, hoveredGrip: null, activeGrip: null,
        previewEntities: [], rubberBands: [], selectionBox: null, cursorScreen: null, cursorWorld: null,
        basePoint: null, activeCommand: null, showCrosshair: false, snap: null, gripLabel,
      });
      return rec.texts();
    };
    expect(overlay()).toEqual(expect.arrayContaining(['Door Width', 'Flip Hinge Side', 'Flip Swing Direction']));
    const shown = overlay((name) => `[${name}]`);
    expect(shown).toEqual(expect.arrayContaining(['[Door Width]', '[Flip Hinge Side]', '[Flip Swing Direction]']));
    expect(shown).not.toContain('Door Width');
  });
});

// ---------- 10. QUICK MEASURE ----------

describe('drawQuickMeasureOverlay', () => {
  it('draws four dashed orange rays, corner boxes, distance badges and the area', () => {
    run(() =>
      drawQuickMeasureOverlay(
        ctx,
        {
          cursor: { x: 0, y: 0 },
          left: { point: { x: -40, y: 0 }, dist: 40 },
          right: { point: { x: 60, y: 0 }, dist: 60 },
          up: { point: { x: 0, y: 30 }, dist: 30 },
          down: { point: { x: 0, y: -20 }, dist: 20 },
          enclosedArea: 5000,
        },
        toScreen,
        1,
      ),
    );
    expect(rec.texts()).toEqual(['40.0', '60.0', '30.0', '20.0', 'Area 5000.0']);
    const orange = rec.named('stroke').filter((s) => s.state.strokeStyle === '#f97316');
    expect(orange.filter((s) => s.state.dash.length > 0)).toHaveLength(4);
    expect(orange.filter((s) => s.state.dash.length === 0)).toHaveLength(4);
    // All badges sit above all rays
    expect(rec.calls.indexOf(rec.named('fillText')[0])).toBeGreaterThan(rec.calls.indexOf(orange[7]));
  });

  it('skips missing, zero-length and infinite rays and tolerates any precision', () => {
    run(() =>
      drawQuickMeasureOverlay(
        ctx,
        {
          cursor: { x: 0, y: 0 },
          left: { point: { x: 0, y: 0 }, dist: 0 },
          right: { point: { x: Infinity, y: 0 }, dist: Infinity },
          up: { point: { x: 0, y: 10 }, dist: 10 },
        },
        toScreen,
        999,
      ),
    );
    expect(rec.texts()).toHaveLength(1);
    run(() => drawQuickMeasureOverlay(ctx, { cursor: { x: 0, y: 0 } }, toScreen, NaN));
    run(() => drawQuickMeasureOverlay(ctx, { cursor: NAN }, toScreen, 2));
    expect(rec.texts()).toHaveLength(1);
  });
});

// ---------- 11. COMPARE ----------

describe('drawCompareOverlay', () => {
  const a = line('a', { x: 0, y: 0 }, { x: 1, y: 1 });
  const b = line('b', { x: 2, y: 2 }, { x: 3, y: 3 });

  it('recolors clones red/green without mutating the source', () => {
    const fn = vi.fn();
    run(() => drawCompareOverlay(ctx, [a], [b], [], toScreen, fn));
    expect(fn.mock.calls[0]).toEqual([{ ...a, color: '#ef4444' }, '#ef4444']);
    expect(fn.mock.calls[1]).toEqual([{ ...b, color: '#22c55e' }, '#22c55e']);
    expect(a.color).toBe('BYLAYER');
  });

  it('recolors nested xref content', () => {
    const xref: XrefEntity = {
      ...base('x'),
      type: 'xref',
      name: 'n',
      fileName: 'f',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [{ ...a, color: '#123456' }],
    };
    const fn = vi.fn();
    run(() => drawCompareOverlay(ctx, [xref], [], [], toScreen, fn));
    expect((fn.mock.calls[0][0] as XrefEntity).entities[0].color).toBe('#ef4444');
    expect(xref.entities[0].color).toBe('#123456');
  });

  it('scallops plain polygons outward for either winding and strokes magenta then yellow', () => {
    for (const loop of [square(100), [...square(100)].reverse()]) {
      resetCtx();
      run(() => drawCompareOverlay(ctx, [], [], [loop], toScreen, vi.fn()));
      expect(rec.named('stroke').map((s) => s.state.strokeStyle)).toEqual(['rgba(217, 70, 239, 0.6)', '#facc15']);
      expect(rec.count('lineTo')).toBeGreaterThan(60);
      // The square spans x 400..600 / y 100..300 on screen: no scallop may cut inside it
      for (const { args } of rec.named('lineTo')) {
        const inside = args[0] > 401 && args[0] < 599 && args[1] > 101 && args[1] < 299;
        expect(inside).toBe(false);
      }
    }
  });

  it('honors bulges already present (compareDrawings output)', () => {
    const bulged = square(100).map((p) => ({ ...p, bulge: 0.52 }));
    run(() => drawCompareOverlay(ctx, [], [], [bulged], toScreen, vi.fn()));
    const ys = rec.named('lineTo').map((c) => c.args[1]);
    expect(Math.max(...ys)).toBeGreaterThan(345); // one deep arc per edge: sagitta = 0.52 × 100 px
  });

  it('skips degenerate clouds and stays balanced when the callback throws', () => {
    run(() => drawCompareOverlay(ctx, [], [], [[], [{ x: 0, y: 0 }], [NAN, NAN, NAN]], toScreen, vi.fn()));
    expect(rec.count('stroke')).toBe(0);
    expect(() =>
      drawCompareOverlay(ctx, [a], [], [], toScreen, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(rec.depth).toBe(0);
  });
});

// ---------- 12. TRACE ----------

describe('drawTraceBannerAndOverlay', () => {
  const trace: TraceOverlay = {
    id: 't',
    name: 'Review 1',
    author: 'QA',
    createdAt: '',
    visible: true,
    entities: [line('a', { x: 0, y: 0 }, { x: 1, y: 1 })],
  };

  it('draws trace entities (BYLAYER ones in markup red), then border and banner', () => {
    const fn = vi.fn((_e: CadEntity, _c?: string) => expect(rec.count('strokeRect')).toBe(0));
    run(() => drawTraceBannerAndOverlay(ctx, trace, toScreen, 800, 600, fn));
    expect(fn).toHaveBeenCalledTimes(1);
    const [drawn, color] = fn.mock.calls[0];
    const src = trace.entities[0];
    if (src.color === 'BYLAYER' || src.color === 'BYBLOCK') {
      // Review comments must never look like base geometry.
      expect(color).toBe('#f43f5e');
      expect(drawn).toEqual({ ...src, color: '#f43f5e' });
    } else {
      expect(drawn).toEqual(src);
      expect(color).toBeUndefined();
    }
    expect(rec.named('strokeRect')[0].args).toEqual([2, 2, 796, 596]);
    expect(rec.texts()).toEqual(['TRACE: Review 1 — QA']);
    expect(rec.count('fillRect')).toBe(0); // base drawing is never tinted
  });

  it('isolates state changes made by the entity callback', () => {
    run(() =>
      drawTraceBannerAndOverlay(ctx, trace, toScreen, 800, 600, () => {
        ctx.globalAlpha = 0.1;
        ctx.setLineDash([1, 1]);
      }),
    );
    expect(rec.named('strokeRect')[0].state).toMatchObject({ globalAlpha: 1, dash: [] });
  });

  it('does nothing when hidden and restores when the callback throws', () => {
    run(() => drawTraceBannerAndOverlay(ctx, { ...trace, visible: false }, toScreen, 800, 600, vi.fn()));
    expect(rec.calls).toHaveLength(0);
    expect(() =>
      drawTraceBannerAndOverlay(ctx, trace, toScreen, 800, 600, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(rec.depth).toBe(0);
  });
});

// ---------- 13. LASSO / FENCE ----------

describe('drawSelectionLassoOrFence', () => {
  it('window lasso: solid blue closed fill', () => {
    run(() => drawSelectionLassoOrFence(ctx, square(50), 'lasso-window', toScreen));
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#38bdf8', dash: [] });
    expect(rec.count('closePath')).toBe(1);
    expect(rec.count('fill')).toBe(1);
  });

  it('crossing lasso: dashed green closed fill', () => {
    run(() => drawSelectionLassoOrFence(ctx, square(50), 'lasso-crossing', toScreen));
    expect(rec.named('stroke')[0].state).toMatchObject({ strokeStyle: '#4ade80', dash: [6, 4] });
    expect(rec.count('fill')).toBe(1);
  });

  it('fence: dashed open polyline with no fill; needs two points', () => {
    run(() => drawSelectionLassoOrFence(ctx, square(50), 'fence', toScreen));
    expect(rec.named('stroke')[0].state.dash).toEqual([6, 4]);
    expect(rec.count('closePath') + rec.count('fill')).toBe(0);
    const n = rec.calls.length;
    run(() => drawSelectionLassoOrFence(ctx, [{ x: 0, y: 0 }, NAN], 'fence', toScreen));
    expect(rec.calls).toHaveLength(n);
  });
});

// ---------- 14. ISOMETRIC GRID ----------

describe('drawIsometricGrid', () => {
  const segments = () => {
    const out: { deg: number; a: number[]; b: number[] }[] = [];
    rec.calls.forEach((c, i) => {
      if (c.name !== 'lineTo') return;
      const a = rec.calls[i - 1].args;
      const b = c.args;
      const deg = (Math.atan2(-(b[1] - a[1]), b[0] - a[0]) * 180) / Math.PI;
      out.push({ deg: Math.round(deg), a, b });
    });
    return out;
  };

  it('draws only 30° / 150° / 90° lines in minor + major passes', () => {
    run(() => drawIsometricGrid(ctx, 800, 600, { x: 0, y: 0, zoom: 2 }, 10, 'dark'));
    expect(new Set(segments().map((s) => s.deg))).toEqual(new Set([30, 150, 90]));
    expect(rec.count('stroke')).toBe(2);
    expect(rec.named('stroke')[0].state.strokeStyle).not.toBe(rec.named('stroke')[1].state.strokeStyle);
  });

  it('passes one line of each family through the world origin under a panned camera', () => {
    run(() => drawIsometricGrid(ctx, 800, 600, { x: 37, y: -21, zoom: 2 }, 10, 'light'));
    const o = { x: 400 - 37 * 2, y: 300 - 21 * 2 };
    const through = segments().filter(({ a, b }) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return Math.abs((b[0] - a[0]) * (o.y - a[1]) - (b[1] - a[1]) * (o.x - a[0])) / len < 1e-6;
    });
    expect(through.map((s) => s.deg).sort((x, y) => x - y)).toEqual([30, 90, 150]);
    expect(rec.named('stroke')[0].state.strokeStyle).toContain('15, 23, 42');
  });

  it('adapts density at extreme zooms and rejects invalid input', () => {
    for (const zoom of [1e-5, 0.01, 50, 1e5]) {
      resetCtx();
      run(() => drawIsometricGrid(ctx, 800, 600, { x: 0, y: 0, zoom }, 10, 'dark'));
      expect(rec.count('lineTo')).toBeGreaterThan(10);
      expect(rec.count('lineTo')).toBeLessThan(400);
    }
    resetCtx();
    run(() => drawIsometricGrid(ctx, 800, 600, { x: 0, y: 0, zoom: 2 }, 0, 'dark'));
    run(() => drawIsometricGrid(ctx, 800, 600, { x: 0, y: 0, zoom: 2 }, Infinity, 'dark'));
    run(() => drawIsometricGrid(ctx, 800, 600, { x: 0, y: 0, zoom: 0 }, 10, 'dark'));
    run(() => drawIsometricGrid(ctx, 0, 0, { x: NaN, y: 0, zoom: 2 }, 10, 'dark'));
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------- 15. STROKEBATCHER & LAYER LOOKUP FAST PATH ----------

describe('StrokeBatcher per-layer bucket cache and exact getLayer lookup', () => {
  const emptyOverlay = {
    selectedIds: new Set<string>(),
    hoveredId: null,
    hoveredGrip: null,
    activeGrip: null,
    previewEntities: [],
    rubberBands: [],
    selectionBox: null,
    snap: null,
    cursorScreen: null,
    cursorWorld: null,
    basePoint: null,
    activeCommand: null,
    theme: 'dark' as const,
    showCrosshair: false,
  };

  it('avoids repeated toLowerCase() calls during batched BYLAYER scene rendering and exact getLayer lookups', () => {
    const doc = createBlankDocument('FastLayerBucketTest', 'mm');
    for (let k = 0; k < 5; k++) {
      doc.layers.push({
        name: `L${k}`,
        color: '#38bdf8',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        locked: false,
        frozen: false,
        printable: true,
      });
    }
    for (let i = 0; i < 600; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ln_${i}`,
        type: 'line',
        layer: `L${i % 5}`,
        p1: { x: (i % 30) * 10, y: Math.floor(i / 30) * 10 },
        p2: { x: (i % 30) * 10 + 8, y: Math.floor(i / 30) * 10 },
      });
    }
    doc.camera = { x: 150, y: 100, zoom: 2 };
    // Warm scene index before counting render-time layer/bucket lookups.
    renderCadScene(ctx, 800, 600, doc, emptyOverlay);
    resetCtx();

    const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      renderCadScene(ctx, 800, 600, doc, emptyOverlay);
      expect(lowerSpy.mock.calls.length).toBeLessThan(120);

      lowerSpy.mockClear();
      for (let i = 0; i < 200; i++) {
        expect(getLayer(doc, `L${i % 5}`)?.name).toBe(`L${i % 5}`);
      }
      expect(lowerSpy.mock.calls.length).toBe(0);
    } finally {
      lowerSpy.mockRestore();
    }
  });

  it('preserves exact strokeStyle, lineWidth, alpha, and dashes for dashed+ltscale, locked, transparent, BYBLOCK, and mixed-case layers', () => {
    const doc = createBlankDocument('BucketStyleParity', 'mm');
    doc.settings.showLineweights = true;
    doc.layers.push(
      {
        name: 'DASH_LAYER',
        color: '#f97316',
        linetype: 'DASHED',
        lineweight: 0.35,
        visible: true,
        locked: false,
        frozen: false,
        printable: true,
      },
      {
        name: 'LOCKED_TRANS',
        color: '#14b8a6',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        locked: true,
        frozen: false,
        printable: true,
        transparency: 0.3,
      },
      {
        name: 'WALLS',
        color: '#a855f7',
        linetype: 'CONTINUOUS',
        lineweight: 0.5,
        visible: true,
        locked: false,
        frozen: false,
        printable: true,
      },
    );
    doc.blocks.BYBLK = {
      name: 'BYBLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          id: 'blk_line',
          type: 'line',
          layer: '0',
          color: 'BYBLOCK',
          p1: { x: 0, y: 0 },
          p2: { x: 40, y: 0 },
        },
      ],
    };
    // Dashed layer: default ltscale=1, custom ltscale=0.5, and custom ltscale=2.0 MUST produce distinct dash patterns!
    doc.entities.push(
      { ...makeBaseProps(doc), id: 'd_def1', type: 'line', layer: 'DASH_LAYER', ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...makeBaseProps(doc), id: 'd_def2', type: 'line', layer: 'DASH_LAYER', ltscale: 1, p1: { x: 0, y: 5 }, p2: { x: 100, y: 5 } },
      { ...makeBaseProps(doc), id: 'd_half', type: 'line', layer: 'DASH_LAYER', ltscale: 0.5, p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } },
      { ...makeBaseProps(doc), id: 'd_dbl', type: 'line', layer: 'DASH_LAYER', ltscale: 2.0, p1: { x: 0, y: 15 }, p2: { x: 100, y: 15 } },
      // Locked + layer transparency vs entity transparency override
      { ...makeBaseProps(doc), id: 'lk_1', type: 'line', layer: 'LOCKED_TRANS', p1: { x: 0, y: 25 }, p2: { x: 100, y: 25 } },
      { ...makeBaseProps(doc), id: 'lk_tr', type: 'line', layer: 'LOCKED_TRANS', transparency: 0.6, p1: { x: 0, y: 30 }, p2: { x: 100, y: 30 } },
      // Mixed-case layer reference ("walls" vs "WALLS")
      { ...makeBaseProps(doc), id: 'mc_1', type: 'line', layer: 'walls', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
      { ...makeBaseProps(doc), id: 'mc_2', type: 'line', layer: 'WALLS', p1: { x: 0, y: 45 }, p2: { x: 100, y: 45 } },
      // Block with BYBLOCK child inheriting insert's explicit color
      {
        ...makeBaseProps(doc),
        id: 'ins_byblk',
        type: 'insert',
        layer: '0',
        color: '#ef4444',
        blockName: 'BYBLK',
        position: { x: 0, y: 60 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      },
    );
    doc.camera = { x: 50, y: 30, zoom: 5 };
    doc.settings.gridVisible = false;

    resetCtx();
    renderCadScene(ctx, 800, 600, doc, emptyOverlay);
    const strokes = rec.named('stroke');

    // Orange dashed strokes must have 3 distinct dash arrays (ltscale 1, 0.5, 2.0)
    const orangeDashes = new Set(
      strokes
        .filter((s) => s.state.strokeStyle === '#f97316')
        .map((s) => JSON.stringify(s.state.dash)),
    );
    expect(orangeDashes.size).toBe(3);

    // Locked+transparent teal strokes: layer transparency 0.3 * 0.52 = 0.364, entity transparency 0.6 * 0.52 = 0.208
    const tealAlphas = strokes
      .filter((s) => s.state.strokeStyle === '#14b8a6')
      .map((s) => Number(s.state.globalAlpha.toFixed(3)))
      .sort((a, b) => a - b);
    expect(tealAlphas).toEqual([0.208, 0.364]);

    // Mixed-case "walls" and "WALLS" both resolve to WALLS purple (#a855f7) with 0.5mm weight
    const wallStrokes = strokes.filter((s) => s.state.strokeStyle === '#a855f7');
    expect(wallStrokes.length).toBeGreaterThanOrEqual(1);
    expect(wallStrokes[0].state.lineWidth).toBeCloseTo(0.5 * 4.5, 2);

    // BYBLOCK insert child inherits #ef4444 from parent insert
    expect(strokes.some((s) => s.state.strokeStyle === '#ef4444')).toBe(true);
  });
});

// ---------- 16. SUB-PIXEL LOD & BATCHER PRESERVATION (CAUSE 1) ----------

describe('Sub-pixel LOD for text, mtext, hatch, and dimension without breaking batching or visibility', () => {
  const emptyOverlay = {
    selectedIds: new Set<string>(),
    hoveredId: null as string | null,
    hoveredGrip: null,
    activeGrip: null,
    previewEntities: [],
    rubberBands: [],
    selectionBox: null,
    snap: null,
    cursorScreen: null,
    cursorWorld: null,
    basePoint: null,
    activeCommand: null,
    theme: 'dark' as const,
    showCrosshair: false,
  };

  function makeMixedHeavyDoc(): CadDocument {
    const doc = createBlankDocument('SubpixelLodTest', 'mm');
    doc.settings.gridVisible = false;
    for (let i = 0; i < 100; i++) {
      const x = (i % 10) * 500;
      const y = Math.floor(i / 10) * 500;
      doc.entities.push(
        { ...makeBaseProps(doc), id: `ln_${i}`, type: 'line', p1: { x, y }, p2: { x: x + 400, y } },
        { ...makeBaseProps(doc), id: `tx_${i}`, type: 'text', position: { x, y: y + 20 }, text: `T${i}`, height: 2.5, rotation: 0, align: 'left' },
        { ...makeBaseProps(doc), id: `mt_${i}`, type: 'mtext', position: { x, y: y + 40 }, text: `M${i}`, height: 2.5, width: 20, rotation: 0, lineSpacing: 1 },
        {
          ...makeBaseProps(doc),
          id: `ht_${i}`,
          type: 'hatch',
          loops: [[
            { x, y: y + 60 },
            { x: x + 5, y: y + 60 },
            { x: x + 5, y: y + 65 },
            { x, y: y + 65 },
          ]],
          pattern: 'SOLID',
          scale: 1,
          angle: 0,
        },
        {
          ...makeBaseProps(doc),
          id: `dm_${i}`,
          type: 'dimension',
          dimType: 'linear',
          p1: { x, y: y + 80 },
          p2: { x: x + 10, y: y + 80 },
          textPos: { x: x + 5, y: y + 85 },
          styleOverrides: { textHeight: 2.5 },
        },
      );
    }
    return doc;
  }

  it('keeps batched stroke/fill/save/fillText counts O(1) when zoomed far out in Model Space', () => {
    const doc = makeMixedHeavyDoc();
    // zoom=0.1 -> text capPx=0.25 (<1.4), hatch spanPx=0.5 (<1.2), dim spanPx~1.0 (<4) & dimCapPx=0.25 (<1.4)
    doc.camera = { x: 2500, y: 2500, zoom: 0.1 };

    resetCtx();
    renderCadScene(ctx, 800, 600, doc, emptyOverlay);

    expect(rec.count('stroke')).toBeLessThan(30);
    expect(rec.count('fill')).toBe(0);
    // Only the two origin axis labels ("X", "Y") may call fillText — none of the 200 tiny texts/mtexts or 100 tiny dims.
    expect(rec.count('fillText')).toBeLessThanOrEqual(2);
    expect(rec.count('save')).toBeLessThan(40);
  });

  it('always keeps selected and hovered tiny objects visible when zoomed far out (single and bulk selection)', () => {
    const doc = makeMixedHeavyDoc();
    doc.camera = { x: 2500, y: 2500, zoom: 0.1 };

    // Single selected tiny text must still emit a visible selection stroke (#60a5fa)
    resetCtx();
    renderCadScene(ctx, 800, 600, doc, { ...emptyOverlay, selectedIds: new Set(['tx_0']) });
    expect(rec.named('stroke').some((s) => s.state.strokeStyle === '#60a5fa')).toBe(true);

    // Single selected tiny hatch & dimension remain visible
    resetCtx();
    renderCadScene(ctx, 800, 600, doc, { ...emptyOverlay, selectedIds: new Set(['ht_0', 'dm_0']) });
    expect(rec.named('stroke').some((s) => s.state.strokeStyle === '#60a5fa')).toBe(true);

    // Single hovered tiny text on overlay remains visible
    resetCtx();
    renderCadOverlay(ctx, 800, 600, doc, { ...emptyOverlay, hoveredId: 'tx_0' });
    expect(rec.count('stroke')).toBeGreaterThan(0);

    // Bulk selection (>= BULK_SELECTION_DRAW_THRESHOLD entities) stays batched AND draws selection strokes
    const bulkDoc = makeMixedHeavyDoc();
    for (let i = bulkDoc.entities.length; i < BULK_SELECTION_DRAW_THRESHOLD + 20; i++) {
      bulkDoc.entities.push({
        ...makeBaseProps(bulkDoc),
        id: `bulk_ln_${i}`,
        type: 'line',
        p1: { x: (i % 50) * 100, y: Math.floor(i / 50) * 100 },
        p2: { x: (i % 50) * 100 + 80, y: Math.floor(i / 50) * 100 },
      });
    }
    bulkDoc.camera = { x: 2500, y: 2500, zoom: 0.1 };
    const allIds = new Set(bulkDoc.entities.map((e) => e.id));
    resetCtx();
    renderCadScene(ctx, 800, 600, bulkDoc, { ...emptyOverlay, selectedIds: allIds });
    expect(rec.count('stroke')).toBeLessThan(30);
    expect(rec.count('fillText')).toBeLessThanOrEqual(2);
    expect(rec.named('stroke').some((s) => s.state.strokeStyle === '#60a5fa')).toBe(true);
  });

  it('never hides a dimension with large text and small measured span', () => {
    const doc = createBlankDocument('LargeTextSmallSpanDim', 'mm');
    doc.settings.gridVisible = false;
    // Add 350 dummy lines so indexed fast path is active
    for (let i = 0; i < 350; i++) {
      doc.entities.push({ ...makeBaseProps(doc), id: `bg_${i}`, type: 'line', p1: { x: i * 10, y: -500 }, p2: { x: i * 10 + 5, y: -500 } });
    }
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'big_text_dim',
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 0.5, y: 0 },
      textPos: { x: 0.25, y: 0.2 },
      styleOverrides: { textHeight: 20 },
      textOverride: 'BIG',
    });
    // zoom=0.5 -> measured distance is 0.25px, yet text height is 10px (>= 1.4px)!
    doc.camera = { x: 0, y: 0, zoom: 0.5 };

    resetCtx();
    renderCadScene(ctx, 800, 600, doc, emptyOverlay);
    expect(rec.named('fillText').some((c) => String(c.args[0]).includes('BIG'))).toBe(true);
  });

  it('keeps normal zoom, Paper Space, and Plot Preview rendering unchanged', () => {
    const doc = createBlankDocument('NormalAndPaperParity', 'mm');
    doc.settings.gridVisible = false;
    for (let i = 0; i < 320; i++) {
      doc.entities.push({ ...makeBaseProps(doc), id: `ln_${i}`, type: 'line', p1: { x: i * 2, y: 100 }, p2: { x: i * 2 + 1, y: 100 } });
    }
    doc.entities.push(
      { ...makeBaseProps(doc), id: 'tx_vis', type: 'text', position: { x: 0, y: 0 }, text: 'HELLO', height: 5, rotation: 0, align: 'left' },
      {
        ...makeBaseProps(doc),
        id: 'ht_vis',
        type: 'hatch',
        loops: [[
          { x: 10, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 10 },
          { x: 10, y: 10 },
        ]],
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
      },
      {
        ...makeBaseProps(doc),
        id: 'dm_vis',
        type: 'dimension',
        dimType: 'linear',
        p1: { x: 0, y: -15 },
        p2: { x: 30, y: -15 },
        textPos: { x: 15, y: -25 },
        styleOverrides: { textHeight: 4 },
      },
    );
    // Normal zoom: everything >= 10px
    doc.camera = { x: 15, y: 0, zoom: 5 };
    resetCtx();
    renderCadScene(ctx, 800, 600, doc, emptyOverlay);
    expect(rec.named('fillText').some((c) => String(c.args[0]) === 'HELLO')).toBe(true);
    expect(rec.named('fillText').some((c) => String(c.args[0]).includes('30'))).toBe(true);
    expect(rec.count('fill')).toBeGreaterThanOrEqual(1);

    // Paper Space / Plot Preview: even tiny hatches & dimensions stay rendered (never Model-Space LOD culled)
    const layout = doc.layouts[0];
    resetCtx();
    renderPaperSpaceLayout(ctx, 800, 600, doc, layout);
    const paperFills = rec.count('fill');
    const paperTexts = rec.count('fillText');
    expect(paperFills).toBeGreaterThanOrEqual(1);
    expect(paperTexts).toBeGreaterThanOrEqual(1);

    resetCtx();
    renderPlotPreview(ctx, 800, 600, doc, layout);
    expect(rec.count('fill')).toBe(paperFills);
    expect(rec.count('fillText')).toBe(paperTexts);
  });
});

// ---------- 17. A MOVED DIMENSION VALUE ZOOMED OUT AND ON LARGE DRAWINGS (maal-tekst-udenfor-01) ----------

describe('a dimension value moved outside its dimension line, zoomed out and on large drawings', () => {
  const overlay = {
    selectedIds: new Set<string>(), hoveredId: null as string | null, hoveredGrip: null, activeGrip: null,
    previewEntities: [], rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, theme: 'dark' as const, showCrosshair: false,
  };
  const W = 800;
  const H = 600;

  /** 2,000 short lines far away (a large drawing) and one 100 mm dimension whose value was moved to x 400. */
  function largeDoc(): { doc: CadDocument; dim: DimensionEntity } {
    const doc = createBlankDocument('MovedValueLarge', 'mm');
    doc.settings.gridVisible = false;
    doc.dimStyle = { ...doc.dimStyle, textHeight: 2.5, arrowSize: 2.5 };
    doc.dimStyles = [doc.dimStyle];
    for (let i = 0; i < 2000; i++) {
      const x = 5000 + (i % 50) * 40;
      const y = 5000 + Math.floor(i / 50) * 40;
      doc.entities.push({ ...makeBaseProps(doc), id: `ln_${i}`, type: 'line', p1: { x, y }, p2: { x: x + 20, y } } as CadEntity);
    }
    const dim = {
      ...makeBaseProps(doc), id: 'moved', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 10 }, userTextPos: { x: 400, y: 10 },
    } as DimensionEntity;
    doc.entities.push(dim);
    return { doc, dim };
  }
  const toScreenX = (doc: CadDocument, x: number) => W / 2 + (x - doc.camera.x) * doc.camera.zoom;

  it('draws the value at its moved place when only the value is in view (the dimension line itself is off screen)', () => {
    const { doc, dim } = largeDoc();
    const label = computeDimensionGeometry(dim, doc).label;
    doc.camera = { x: 400, y: 10, zoom: 8 };
    resetCtx();
    renderCadScene(ctx, W, H, doc, overlay);
    const i = rec.calls.findIndex((c) => c.name === 'fillText' && c.args[0] === label);
    expect(i, `the moved value "${label}" is not drawn`).toBeGreaterThan(-1);
    const at = rec.calls.slice(0, i).filter((c) => c.name === 'translate').pop()!;
    // The value's middle stands on screen near the middle of the view, where x 400 is.
    expect(Math.abs(at.args[0] - toScreenX(doc, 400))).toBeLessThan(40);
  });

  it('still draws the continued dimension line out to the moved value when zoomed out so far that the value itself is too small to draw', () => {
    const { doc } = largeDoc();
    // Lettering 2.5 mm at zoom 0.4 is 1 px: too small for text, but the dimension spans 160 px.
    doc.camera = { x: 200, y: 10, zoom: 0.4 };
    resetCtx();
    renderCadScene(ctx, W, H, doc, overlay);
    // With the dimension line following the value, the stored place (y 10) lies on the dimension line.
    const lineY = H / 2 - (10 - doc.camera.y) * doc.camera.zoom;
    const xs = rec.calls
      .filter((c) => (c.name === 'lineTo' || c.name === 'moveTo') && Math.abs((c.args[1] as number) - lineY) < 1)
      .map((c) => c.args[0] as number);
    // The dimension line is continued past the second extension line (x 100) to the value at x 400.
    expect(xs.some((x) => x > toScreenX(doc, 380))).toBe(true);
  });

  it('keeps a tiny stub that reaches the moved value when the whole dimension is a few pixels wide', () => {
    const { doc } = largeDoc();
    doc.camera = { x: 200, y: 10, zoom: 0.008 };
    resetCtx();
    renderCadScene(ctx, W, H, doc, { ...overlay, selectedIds: new Set(['moved']) });
    const sel = rec.named('stroke').filter((s) => s.state.strokeStyle === '#60a5fa');
    expect(sel.length).toBeGreaterThan(0);
  });
});

// ---------- POINT SIZE ON SCREEN (tastatur-valg-01) ----------

describe('PDSIZE on the model canvas', () => {
  // PDMODE 34 = plus with a circle: the circle radius is S/2, where S is the mark size in pixels.
  const circleRadius = (pdsize: number, zoom = 2): number | undefined => {
    resetCtx();
    const doc = createBlankDocument('Points', 'mm');
    doc.camera = { x: 0, y: 0, zoom };
    doc.settings.pdmode = 34;
    doc.settings.pdsize = pdsize;
    doc.entities.push({ ...makeBaseProps(doc), id: 'p1', type: 'point', position: { x: 0, y: 0 } } as CadEntity);
    renderCadScene(ctx, 800, 600, doc, {
      theme: 'dark', selectedIds: new Set(),
      hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
      rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
      basePoint: null, activeCommand: null, showCrosshair: false,
    });
    const arc = rec.named('arc').find((c) => Math.abs(Number(c.args[0]) - 400) < 0.5 && Math.abs(Number(c.args[1]) - 300) < 0.5);
    return arc ? Number(arc.args[2]) : undefined;
  };

  it('a positive PDSIZE is a size in drawing units, so it grows with the zoom', () => {
    expect(circleRadius(20)).toBeCloseTo(20, 5); // S = 20 units × 2 px = 40 px
    expect(circleRadius(200)).toBeCloseTo(200, 5);
    expect(circleRadius(20, 4)).toBeCloseTo(40, 5);
  });

  it('PDSIZE 0 is 5 % and a negative PDSIZE that percent of the view height', () => {
    expect(circleRadius(0)).toBeCloseTo(7.5, 5); // S = 5 / 200 × 600 px = 15 px
    expect(circleRadius(-20)).toBeCloseTo(30, 5); // S = 20 / 200 × 600 px = 60 px
    expect(circleRadius(-20, 8)).toBeCloseTo(30, 5); // relative sizes do not follow the zoom
  });

  it('a very small mark is still drawn 4 px across', () => {
    expect(circleRadius(0.1)).toBeCloseTo(2, 5);
  });
});
