import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  type ArcEntity,
  type CadDocument,
  type CircleEntity,
  type EllipseEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
  type WipeoutEntity,
} from './types';
import { parseCadInput, parseNumberExpr } from './coords';
import { saveBlockEditorSession } from './blockOps';
import { summarizeDwgExportSimplifications } from '../dwg/writer';
import { summarizeDxfExportSimplifications } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { polygonArea, traceEnclosedCycle, type CurvePrimitive } from '../geom/index';
import {
  computeWheelZoomFactor,
  renderCadScene,
  worldToScreen,
  type RenderOverlayState,
} from '../renderer/index';

const baseProps = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
};

function makeDoc(entities: CadDocument['entities']): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    entities,
  };
}

function makeOverlay(overrides: Partial<RenderOverlayState> = {}): RenderOverlayState {
  return {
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
    theme: 'dark',
    showCrosshair: false,
    ...overrides,
  };
}

interface RecordedStrokeCanvas {
  ctx: CanvasRenderingContext2D;
  segments: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  arcs: Array<{ x: number; y: number; r: number; sa: number; ea: number }>;
}

function createRecordingCanvasContext(): RecordedStrokeCanvas {
  const segments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const arcs: Array<{ x: number; y: number; r: number; sa: number; ea: number }> = [];
  let curX = 0;
  let curY = 0;
  let pathOps: Array<
    | { kind: 'seg'; x1: number; y1: number; x2: number; y2: number }
    | { kind: 'arc'; x: number; y: number; r: number; sa: number; ea: number }
  > = [];

  const noop = () => {};
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#fff',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    scale: noop,
    rotate: noop,
    translate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    rect: noop,
    closePath: noop,
    fill: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    getLineDash: () => [],
    drawImage: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
    beginPath: () => {
      pathOps = [];
    },
    moveTo: (x: number, y: number) => {
      curX = x;
      curY = y;
    },
    lineTo: (x: number, y: number) => {
      pathOps.push({ kind: 'seg', x1: curX, y1: curY, x2: x, y2: y });
      curX = x;
      curY = y;
    },
    arc: (x: number, y: number, r: number, sa: number, ea: number) => {
      pathOps.push({ kind: 'arc', x, y, r, sa, ea });
    },
    stroke: () => {
      for (const op of pathOps) {
        if (op.kind === 'seg') segments.push({ x1: op.x1, y1: op.y1, x2: op.x2, y2: op.y2 });
        else arcs.push({ x: op.x, y: op.y, r: op.r, sa: op.sa, ea: op.ea });
      }
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, segments, arcs };
}

describe('Wave 2B #17 — European decimal comma & semicolon CAD input (coords.ts)', () => {
  it('parses decimal-comma numbers and arithmetic expressions in parseNumberExpr', () => {
    expect(parseNumberExpr('12,5')).toBeCloseTo(12.5, 10);
    expect(parseNumberExpr(',5')).toBeCloseTo(0.5, 10);
    expect(parseNumberExpr('12,')).toBeCloseTo(12, 10);
    expect(parseNumberExpr('-0,25')).toBeCloseTo(-0.25, 10);
    expect(parseNumberExpr('1,5e2')).toBeCloseTo(150, 10);
    expect(parseNumberExpr('-(25,4 + 12,7) / 2')).toBeCloseTo(-19.05, 10);
    expect(parseNumberExpr('(10,5 + 4,5) * 2,5')).toBeCloseTo(37.5, 10);
    // Rejects malformed double-comma numbers
    expect(parseNumberExpr('12,5,3')).toBeNull();
    expect(parseNumberExpr(',,')).toBeNull();
  });

  it('parses European x;y Cartesian coordinates with absolute, relative, and UCS modes', () => {
    const absRes = parseCadInput('12,5;34,2');
    expect(absRes).toEqual({ kind: 'point', point: { x: 12.5, y: 34.2 } });

    const relRes = parseCadInput('@12,5;-3,25', { x: 100, y: 50 });
    expect(relRes.kind).toBe('point');
    if (relRes.kind === 'point') {
      expect(relRes.point.x).toBeCloseTo(112.5, 8);
      expect(relRes.point.y).toBeCloseTo(46.75, 8);
    }

    const ucs90 = { origin: { x: 10, y: 20 }, rotation: Math.PI / 2, name: 'ROT90' };
    const ucsPlain = parseCadInput('10,5;0', null, null, ucs90);
    expect(ucsPlain.kind).toBe('point');
    if (ucsPlain.kind === 'point') {
      expect(ucsPlain.point.x).toBeCloseTo(10, 8);
      expect(ucsPlain.point.y).toBeCloseTo(30.5, 8);
    }

    const ucsRel = parseCadInput('@10,5;0', { x: 5, y: 5 }, null, ucs90);
    expect(ucsRel.kind).toBe('point');
    if (ucsRel.kind === 'point') {
      expect(ucsRel.point.x).toBeCloseTo(5, 8);
      expect(ucsRel.point.y).toBeCloseTo(15.5, 8);
    }

    // '#' forces WCS regardless of active UCS
    const wcsForced = parseCadInput('#0,5;1,5', null, null, ucs90);
    expect(wcsForced).toEqual({ kind: 'point', point: { x: 0.5, y: 1.5 } });
  });

  it('supports decimal commas in polar input while preserving classic x,y Cartesian syntax', () => {
    const polar = parseCadInput('@12,5<90', { x: 1, y: 2 });
    expect(polar.kind).toBe('point');
    if (polar.kind === 'point') {
      expect(polar.isRelativePolar).toBe(true);
      expect(polar.point.x).toBeCloseTo(1, 8);
      expect(polar.point.y).toBeCloseTo(14.5, 8);
    }

    const polarDecimalAngle = parseCadInput('@10,5<45,5', { x: 0, y: 0 });
    expect(polarDecimalAngle.kind).toBe('point');
    if (polarDecimalAngle.kind === 'point') {
      const rad = (45.5 * Math.PI) / 180;
      expect(polarDecimalAngle.point.x).toBeCloseTo(10.5 * Math.cos(rad), 8);
      expect(polarDecimalAngle.point.y).toBeCloseTo(10.5 * Math.sin(rad), 8);
    }

    // Backwards-compatible AutoCAD x,y Cartesian
    expect(parseCadInput('100,50')).toEqual({ kind: 'point', point: { x: 100, y: 50 } });
    expect(parseCadInput('@10,20', { x: 5, y: 5 })).toEqual({ kind: 'point', point: { x: 15, y: 25 } });
    expect(parseCadInput('#5,5')).toEqual({ kind: 'point', point: { x: 5, y: 5 } });
  });
});

describe('Wave 2B #17 — Precision trackpad & wheel zoom normalization (computeWheelZoomFactor)', () => {
  it('matches exact stepBase on standard mouse wheel notches and scales smoothly on trackpads', () => {
    expect(computeWheelZoomFactor(-100, 0, 0, 1.18)).toBeCloseTo(1.18, 10);
    expect(computeWheelZoomFactor(100, 0, 0, 1.18)).toBeCloseTo(1 / 1.18, 10);
    expect(computeWheelZoomFactor(-100, 0, 0, 1.15)).toBeCloseTo(1.15, 10);

    // Small precision trackpad delta produces gentle proportional zoom instead of a full step jump
    const trackpadZoom = computeWheelZoomFactor(-4, 0, 0, 1.18);
    expect(trackpadZoom).not.toBeNull();
    expect(trackpadZoom!).toBeCloseTo(Math.pow(1.18, 0.04), 10);
    expect(trackpadZoom!).toBeGreaterThan(1);
    expect(trackpadZoom!).toBeLessThan(1.02);
  });

  it('ignores pure or predominantly horizontal trackpad swipes and non-finite/zero deltas', () => {
    expect(computeWheelZoomFactor(0, 50, 0)).toBeNull();
    expect(computeWheelZoomFactor(1e-9, 0, 0)).toBeNull();
    expect(computeWheelZoomFactor(Number.NaN, 0, 0)).toBeNull();
    expect(computeWheelZoomFactor(Number.POSITIVE_INFINITY, 0, 0)).toBeNull();

    // Predominantly horizontal gesture (|deltaX| > 2 * |deltaY| and |deltaY| < 40) -> no-op
    expect(computeWheelZoomFactor(5, 30, 0)).toBeNull();
    expect(computeWheelZoomFactor(-10, -45, 0)).toBeNull();

    // Strong vertical scroll with horizontal drift (|deltaY| >= 40) still zooms
    expect(computeWheelZoomFactor(50, 120, 0, 1.18)).toBeCloseTo(Math.pow(1.18, -0.5), 10);
  });

  it('normalizes DOM_DELTA_LINE / DOM_DELTA_PAGE and clamps extreme wheel bursts', () => {
    // Line mode (deltaMode=1) multiplies by 25: -4 lines === -100 px
    expect(computeWheelZoomFactor(-4, 0, 1, 1.18)).toBeCloseTo(1.18, 10);
    // Page mode (deltaMode=2) multiplies by 100: -1 page === -100 px
    expect(computeWheelZoomFactor(-1, 0, 2, 1.18)).toBeCloseTo(1.18, 10);

    // Clamped at ±240 so rapid inertial flicks cannot cause runaway jumps
    const maxIn = computeWheelZoomFactor(-240, 0, 0, 1.18)!;
    const hugeIn = computeWheelZoomFactor(-5000, 0, 0, 1.18)!;
    expect(hugeIn).toBeCloseTo(maxIn, 10);

    const maxOut = computeWheelZoomFactor(240, 0, 0, 1.18)!;
    const hugeOut = computeWheelZoomFactor(5000, 0, 0, 1.18)!;
    expect(hugeOut).toBeCloseTo(maxOut, 10);
  });
});

describe('Wave 2B #18 — Spatial-hashed traceEnclosedCycle scalability (geom/advanced.ts)', () => {
  it('traces enclosed loops in drawings exceeding the old 600-segment ceiling', () => {
    const prims: CurvePrimitive[] = [];
    // Build 220 disconnected small clutter squares (880 segments) around the canvas
    for (let i = 0; i < 220; i++) {
      const ox = 200 + (i % 22) * 20;
      const oy = Math.floor(i / 22) * 20;
      prims.push(
        { kind: 'segment', p1: { x: ox, y: oy }, p2: { x: ox + 10, y: oy } },
        { kind: 'segment', p1: { x: ox + 10, y: oy }, p2: { x: ox + 10, y: oy + 10 } },
        { kind: 'segment', p1: { x: ox + 10, y: oy + 10 }, p2: { x: ox, y: oy + 10 } },
        { kind: 'segment', p1: { x: ox, y: oy + 10 }, p2: { x: ox, y: oy } },
      );
    }
    // Target 40x30 enclosed room with crossing overhangs at [0..40] x [0..30]
    prims.push(
      { kind: 'segment', p1: { x: -10, y: 0 }, p2: { x: 50, y: 0 } },
      { kind: 'segment', p1: { x: -10, y: 30 }, p2: { x: 50, y: 30 } },
      { kind: 'segment', p1: { x: 0, y: -10 }, p2: { x: 0, y: 40 } },
      { kind: 'segment', p1: { x: 40, y: -10 }, p2: { x: 40, y: 40 } },
    );

    expect(prims.length).toBeGreaterThan(880);
    const loop = traceEnclosedCycle(prims, { x: 20, y: 15 });
    expect(loop).not.toBeNull();
    expect(loop!.length).toBe(4);
    expect(Math.abs(polygonArea(loop!))).toBeCloseTo(1200, 1);
  });

  it('prioritizes nearest 4,000 segments to seedPoint on massive 4,500+ segment drawings', () => {
    const prims: CurvePrimitive[] = [];
    // 4,500 distant segments far away from seedPoint
    for (let i = 0; i < 4500; i++) {
      const ox = 10000 + (i % 90) * 15;
      const oy = 10000 + Math.floor(i / 90) * 15;
      prims.push({ kind: 'segment', p1: { x: ox, y: oy }, p2: { x: ox + 8, y: oy + 4 } });
    }
    // Target 20x20 square centered at (10, 10)
    prims.push(
      { kind: 'segment', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: 'segment', p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { kind: 'segment', p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { kind: 'segment', p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    );

    const loop = traceEnclosedCycle(prims, { x: 10, y: 10 });
    expect(loop).not.toBeNull();
    expect(Math.abs(polygonArea(loop!))).toBeCloseTo(400, 1);
  });

  it('handles oversized spanning segments (>256 cells) and peels deep dangling degree-1 chains', () => {
    const prims: CurvePrimitive[] = [];
    // Many tiny segments (length 1) so avgLen is small and the long boundary spans >256 cells
    for (let i = 0; i < 300; i++) {
      const x = 500 + i * 2;
      prims.push({ kind: 'segment', p1: { x, y: 500 }, p2: { x: x + 1, y: 500 } });
    }
    // Target box formed by two huge spanning lines (length 1000) and two vertical walls at x=0 and x=10
    prims.push(
      { kind: 'segment', p1: { x: -500, y: 0 }, p2: { x: 500, y: 0 } },
      { kind: 'segment', p1: { x: -500, y: 10 }, p2: { x: 500, y: 10 } },
      { kind: 'segment', p1: { x: 0, y: -5 }, p2: { x: 0, y: 15 } },
      { kind: 'segment', p1: { x: 10, y: -5 }, p2: { x: 10, y: 15 } },
    );
    // Attach a deep 25-segment dangling chain off corner (10, 10) to test O(V+E) queue peeling
    for (let k = 0; k < 25; k++) {
      prims.push({
        kind: 'segment',
        p1: { x: 10 + k * 2, y: 10 + k * 2 },
        p2: { x: 10 + (k + 1) * 2, y: 10 + (k + 1) * 2 },
      });
    }

    const loop = traceEnclosedCycle(prims, { x: 5, y: 5 });
    expect(loop).not.toBeNull();
    expect(loop!.length).toBe(4);
    expect(Math.abs(polygonArea(loop!))).toBeCloseTo(100, 1);
  });
});

describe('Wave 2B #9 — Camera-relative StrokeBatcher precision at UTM coordinates (canvasRenderer.ts)', () => {
  it('renders lines, circles, arcs, polylines, ellipses, and splines at large UTM coordinates without float cancellation', () => {
    // Realistic Danish/European UTM Zone 32N + extreme geodetic scale at very high zoom
    const baseX = 600_000_000;
    const baseY = 6_200_000_000;
    const zoom = 10_000;
    const width = 1000;
    const height = 800;

    const line: LineEntity = {
      ...baseProps,
      id: 'utm-line',
      type: 'line',
      p1: { x: baseX - 0.01, y: baseY - 0.005 },
      p2: { x: baseX + 0.02, y: baseY + 0.01 },
    };
    const circle: CircleEntity = {
      ...baseProps,
      id: 'utm-circle',
      type: 'circle',
      center: { x: baseX + 0.005, y: baseY - 0.002 },
      radius: 0.003,
    };
    const arc: ArcEntity = {
      ...baseProps,
      id: 'utm-arc',
      type: 'arc',
      center: { x: baseX - 0.004, y: baseY + 0.004 },
      radius: 0.0025,
      startAngle: 0,
      endAngle: Math.PI / 2,
    };
    const poly: PolylineEntity = {
      ...baseProps,
      id: 'utm-poly',
      type: 'polyline',
      vertices: [
        { x: baseX - 0.015, y: baseY },
        { x: baseX - 0.005, y: baseY + 0.008 },
      ],
      closed: false,
    };
    const ellipse: EllipseEntity = {
      ...baseProps,
      id: 'utm-ellipse',
      type: 'ellipse',
      center: { x: baseX + 0.012, y: baseY - 0.008 },
      rx: 0.004,
      ry: 0.002,
      rotation: 0,
    };
    const spline: SplineEntity = {
      ...baseProps,
      id: 'utm-spline',
      type: 'spline',
      points: [
        { x: baseX - 0.012, y: baseY - 0.008 },
        { x: baseX, y: baseY - 0.004 },
        { x: baseX + 0.012, y: baseY - 0.008 },
      ],
      closed: false,
      mode: 'fit',
      degree: 3,
    };

    const doc = makeDoc([line, circle, arc, poly, ellipse, spline]);
    doc.camera = { x: baseX, y: baseY, zoom };
    doc.settings = { ...doc.settings, gridVisible: false };

    const rec = createRecordingCanvasContext();
    renderCadScene(rec.ctx, width, height, doc, makeOverlay());

    // Exact expected screen positions via camera-relative worldToScreen
    const expP1 = worldToScreen(line.p1, doc.camera, width, height);
    const expP2 = worldToScreen(line.p2, doc.camera, width, height);
    const matchedLine = rec.segments.find(
      (s) =>
        Math.abs(s.x1 - expP1.x) < 1e-6 &&
        Math.abs(s.y1 - expP1.y) < 1e-6 &&
        Math.abs(s.x2 - expP2.x) < 1e-6 &&
        Math.abs(s.y2 - expP2.y) < 1e-6,
    );
    expect(matchedLine).toBeDefined();

    const expCircle = worldToScreen(circle.center, doc.camera, width, height);
    const matchedCircle = rec.arcs.find(
      (a) =>
        Math.abs(a.x - expCircle.x) < 1e-6 &&
        Math.abs(a.y - expCircle.y) < 1e-6 &&
        Math.abs(a.r - circle.radius * zoom) < 1e-6,
    );
    expect(matchedCircle).toBeDefined();

    const expArc = worldToScreen(arc.center, doc.camera, width, height);
    const matchedArc = rec.arcs.find(
      (a) =>
        Math.abs(a.x - expArc.x) < 1e-6 &&
        Math.abs(a.y - expArc.y) < 1e-6 &&
        Math.abs(a.r - arc.radius * zoom) < 1e-6,
    );
    expect(matchedArc).toBeDefined();

    const expPoly1 = worldToScreen(poly.vertices[0], doc.camera, width, height);
    const expPoly2 = worldToScreen(poly.vertices[1], doc.camera, width, height);
    const matchedPoly = rec.segments.find(
      (s) =>
        Math.abs(s.x1 - expPoly1.x) < 1e-6 &&
        Math.abs(s.y1 - expPoly1.y) < 1e-6 &&
        Math.abs(s.x2 - expPoly2.x) < 1e-6 &&
        Math.abs(s.y2 - expPoly2.y) < 1e-6,
    );
    expect(matchedPoly).toBeDefined();

    // Ellipse & spline tessellated segments must also be emitted cleanly near viewport center
    expect(rec.segments.length).toBeGreaterThan(20);
    for (const seg of rec.segments) {
      expect(Number.isFinite(seg.x1) && Number.isFinite(seg.y1)).toBe(true);
      expect(Number.isFinite(seg.x2) && Number.isFinite(seg.y2)).toBe(true);
    }
  });
});

describe('Wave 2B #13 & #14 — Lossy DWG/DXF detection & BEDIT autosave merge recovery', () => {
  it('flags lossy DWG/DXF simplifications so Ctrl+S keeps dirty/autosave until lossless .f2d save', () => {
    const simpleLine: LineEntity = {
      ...baseProps,
      id: 'l-simple',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
    };
    const simpleDoc = makeDoc([simpleLine]);
    // Strip default extra dimstyles / no-plot Defpoints layer so the baseline doc is 100% AC1004-lossless
    simpleDoc.layers = [
      {
        name: '0',
        color: '#ffffff',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      },
    ];
    simpleDoc.dimStyles = (simpleDoc.dimStyles ?? []).slice(0, 1);
    expect(summarizeDwgExportSimplifications(simpleDoc)).toEqual([]);
    expect(summarizeDxfExportSimplifications(simpleDoc)).toEqual([]);

    const spline: SplineEntity = {
      ...baseProps,
      id: 'sp-lossy',
      type: 'spline',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
        { x: 30, y: 0 },
      ],
      closed: false,
      mode: 'fit',
      degree: 3,
    };
    const dwgLossy = { ...simpleDoc, entities: [spline] };
    expect(summarizeDwgExportSimplifications(dwgLossy)).toContain('splines/ellipses tessellated to polylines');

    const wipeout: WipeoutEntity = {
      ...baseProps,
      id: 'wp-lossy',
      type: 'wipeout',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ],
      showFrame: true,
    };
    expect(summarizeDxfExportSimplifications(makeDoc([wipeout]))).toContain(
      'WIPEOUTs exported as boundary polylines',
    );
  });

  it('merges dirty BEDIT drafts into a recoverable project snapshot across serialize/deserialize', () => {
    const baseDoc = createBlankDocument();
    const origLine: LineEntity = {
      ...baseProps,
      id: 'blk-l1',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 10, y: 0 },
    };
    baseDoc.blocks['DOOR'] = {
      name: 'DOOR',
      basePoint: { x: 0, y: 0 },
      entities: [origLine],
    };

    const editedLine: LineEntity = {
      ...baseProps,
      id: 'blk-l2',
      layer: 'BEDIT_NEW_LAYER',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 25, y: 15 },
    };
    const editedLayers = [
      ...baseDoc.layers,
      {
        name: 'BEDIT_NEW_LAYER',
        color: '#22c55e',
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
        linetype: 'CONTINUOUS' as const,
        lineweight: 0.25,
      },
    ];

    // Mirrors App.tsx buildWindowAutosavePayload merging dirty beditDraft before persisting
    const mergedForAutosave = saveBlockEditorSession(
      baseDoc,
      'DOOR',
      [origLine, editedLine],
      { x: 2, y: 3 },
      editedLayers,
      baseDoc.blocks,
    );
    const serialized = serializeProject(mergedForAutosave, true);
    const recovered = deserializeProject(serialized, 'Recovered');

    expect(recovered.blocks['DOOR']).toBeDefined();
    expect(recovered.blocks['DOOR'].basePoint).toEqual({ x: 2, y: 3 });
    expect(recovered.blocks['DOOR'].entities).toHaveLength(2);
    const recoveredEdited = recovered.blocks['DOOR'].entities.find((e) => e.id === 'blk-l2') as LineEntity | undefined;
    expect(recoveredEdited).toBeDefined();
    expect(recoveredEdited!.p2).toEqual({ x: 25, y: 15 });
    expect(recovered.layers.some((l) => l.name === 'BEDIT_NEW_LAYER')).toBe(true);
  });
});
