import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  pickBestEntity,
  screenInkColor,
  type CadDocument,
  type CadEntity,
  type HatchEntity,
  type ImageEntity,
  type LineEntity,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { exportDocumentToSvg } from '../export/svgExporter';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { renderCadOverlay, renderCadScene, renderPlotPreview, SCREEN_IMAGE_DIM } from './canvasRenderer';

// sort-paa-moerkt-01: black and very dark colours show on the dark canvas, white and very light ones on the light
// canvas. Only the Model Space screen changes; the drawing, the paper sheet, the plot preview and the files do not.

interface Call { font: string; name: string; args: unknown[]; stroke: string; fill: string; alpha: number; width: number }

function recorder() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1, font: '10px sans-serif', lineWidth: 1, fillStyle: '#000', strokeStyle: '#000' };
  const stack: Record<string, unknown>[] = [];
  const canvas = { width: 800, height: 600 };
  const ctx = new Proxy({}, {
    get(_t, key: string) {
      if (key === 'canvas') return canvas;
      if (key in state) return state[key];
      if (key === 'save') return () => { stack.push({ ...state }); };
      if (key === 'restore') return () => { Object.assign(state, stack.pop() ?? {}); };
      if (key === 'measureText') return (t: string) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 });
      if (key === 'getLineDash') return () => [];
      if (key === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') return () => ({ addColorStop: () => undefined });
      return (...args: unknown[]) => {
        calls.push({ font: String(state.font), name: key, args, stroke: String(state.strokeStyle), fill: String(state.fillStyle), alpha: Number(state.globalAlpha), width: Number(state.lineWidth) });
      };
    },
    set(_t, key: string, value) { state[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const props = (id: string, color: string, layer = '0') => ({ id, layer, color, linetype: 'CONTINUOUS' as const, lineweight: -1, ltscale: 1, visible: true });
const line = (id: string, color: string, y: number, layer = '0'): LineEntity =>
  ({ ...props(id, color, layer), type: 'line', p1: { x: -50, y }, p2: { x: 50, y } }) as LineEntity;

function blackDrawing(): CadDocument {
  const doc = createBlankDocument('Logo', 'mm');
  doc.camera = { x: 0, y: 0, zoom: 2 };
  const hatch = { ...props('fill', '#000000'), type: 'hatch', pattern: 'SOLID', solidOpacity: 1, scale: 1, angle: 0,
    loops: [[{ x: -60, y: -60 }, { x: -40, y: -60 }, { x: -40, y: -40 }, { x: -60, y: -40 }]] } as unknown as HatchEntity;
  const text = { ...props('label', '#000000'), type: 'text', position: { x: 0, y: -30 }, text: 'LOGO', height: 5, rotation: 0 } as unknown as TextEntity;
  const mtext = { ...props('note', 'BYLAYER'), type: 'mtext', position: { x: 0, y: -50 }, text: '{\\c0;Black} text', height: 5, width: 60, rotation: 0, lineSpacing: 1 } as MTextEntity;
  doc.entities.push(line('stroke', '#000000', 0), hatch, text, mtext);
  return doc;
}

const view = (theme: 'dark' | 'light', over: Partial<{ selectedIds: Set<string>; hoveredId: string | null }> = {}) => ({
  theme, selectedIds: new Set<string>(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
  rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
  basePoint: null, activeCommand: null, showCrosshair: false, ...over,
});

const strokesOf = (calls: Call[]) => calls.filter((c) => c.name === 'stroke').map((c) => c.stroke);
const fillsOf = (calls: Call[]) => calls.filter((c) => c.name === 'fill').map((c) => c.fill);
const textFills = (calls: Call[], word: string) => calls.filter((c) => c.name === 'fillText' && String(c.args[0]).includes(word)).map((c) => c.fill);

describe('dark Model Space shows black from imported files', () => {
  const shown = screenInkColor('#000000', 'dark');

  it('a black line, solid fill, text and MTEXT colour are drawn visibly; the drawing keeps black', () => {
    const doc = blackDrawing();
    const before = serializeProject(doc);
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, view('dark'));
    expect(strokesOf(calls)).toContain(shown);
    expect(strokesOf(calls)).not.toContain('#000000');
    expect(fillsOf(calls)).toContain(shown);
    expect(textFills(calls, 'LOGO')).toEqual([shown]);
    expect(textFills(calls, 'Black')).toEqual([shown]);
    expect(serializeProject(doc).replace(/"modifiedAt": "[^"]+"/, '')).toBe(before.replace(/"modifiedAt": "[^"]+"/, ''));
    expect(doc.entities[0].color).toBe('#000000');
  });

  it('a black layer (BYLAYER) and BYBLOCK children of a block are visible too', () => {
    const doc = createBlankDocument('Block', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.layers[0].color = '#000000';
    doc.blocks.MARK = { name: 'MARK', basePoint: { x: 0, y: 0 }, entities: [line('child', 'BYBLOCK', 0)] };
    doc.entities.push({ ...props('ins', '#000000'), type: 'insert', blockName: 'MARK', position: { x: 0, y: 20 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    doc.entities.push(line('onlayer', 'BYLAYER', -20));
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, view('dark'));
    expect(strokesOf(calls).filter((s) => s === shown).length).toBeGreaterThanOrEqual(2);
    expect(strokesOf(calls)).not.toContain('#000000');
  });

  it.each([
    [4, 4, 0, 'Gap 4 mm'],
    [10, 4, 0, 'Open end'],
    [10, 7, 1, 'Open end'],
    [10, 7, 0, 'Offenes Ende'],
    [4, 4, 0, 'Near panel'],
  ] as const)('keeps JOIN labels clear of both rings (gap %i, zoom %i, active %i)', (gap, zoom, activeIndex, label) => {
    const doc = createBlankDocument('Horizontal opening', 'mm');
    doc.camera = { x: 0, y: 0, zoom };
    const { ctx, calls } = recorder();
    renderCadOverlay(ctx, 800, 600, doc, {
      ...view('dark'),
      uxOverlay: {
        gapFor: { command: 'JOIN', tabId: 'test' },
        activeIndex,
        markers: [0, gap].map(x => ({
          kind: 'gap', point: { x: label === 'Near panel' ? x - 95 : x, y: 0 }, label: gap === 4 && x ? undefined : label,
        })),
      },
    });
    const dots = calls.filter(c => c.name === 'arc');
    const boxes = calls.filter(c => c.name === 'strokeRect');
    expect(dots).toHaveLength(2);
    expect(boxes).toHaveLength(gap === 4 ? 1 : 2);
    for (const box of boxes) {
      const [x, y, w, h] = box.args as number[];
      for (const dot of dots) {
        const [cx, cy, r] = dot.args as number[];
        expect(Math.max(x - cx, cx - x - w, y - cy, cy - y - h)).toBeGreaterThan(r + 2);
      }
    }
  });

  it('keeps the JOIN flash beneath the open end label on a horizontal edge', () => {
    const doc = createBlankDocument('Open profile', 'mm');
    doc.entities = [line('edge', 'BYLAYER', 0)];
    const { ctx, calls } = recorder();
    renderCadOverlay(ctx, 800, 600, doc, {
      ...view('dark'),
      uxOverlay: {
        markers: [{ kind: 'gap', point: { x: -50, y: 0 }, label: 'Open end' }],
        flash: { changedIds: ['edge'], startedAt: performance.now(), durationMs: 1500 },
      },
    });
    const edge = calls.findIndex(c => c.name === 'stroke' && c.stroke === '#38bdf8');
    const label = calls.findIndex(c => c.name === 'fillText' && c.args[0] === 'Open end');
    expect(edge).toBeGreaterThanOrEqual(0);
    expect(label).toBeGreaterThan(edge);
  });

  it('selection, hover and locked layers are still told apart', () => {
    const doc = blackDrawing();
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    doc.entities.push(line('locked', '#000000', 30, 'LOCKED'));
    const sel = recorder();
    renderCadScene(sel.ctx, 800, 600, doc, view('dark', { selectedIds: new Set(['stroke']) }));
    expect(strokesOf(sel.calls)).toContain('#60a5fa');
    const plain = recorder();
    renderCadScene(plain.ctx, 800, 600, doc, view('dark'));
    const alphas = plain.calls.filter((c) => c.name === 'stroke' && c.stroke === shown).map((c) => c.alpha);
    expect(alphas).toContain(1);
    expect(alphas.some((a) => Math.abs(a - 0.52) < 1e-9)).toBe(true);
    const hov = recorder();
    renderCadOverlay(hov.ctx, 800, 600, doc, view('dark', { hoveredId: 'stroke' }));
    const hover = hov.calls.filter((c) => c.name === 'stroke' && c.stroke === shown);
    expect(hover.length).toBeGreaterThan(0);
    expect(Math.max(...hover.map((c) => c.width))).toBeGreaterThan(1.35);
  });
});

describe('light Model Space shows white and very light colours', () => {
  it('white is drawn as colour 7 and pale yellow dark in its own hue', () => {
    const doc = createBlankDocument('Pale', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.entities.push(line('white', '#ffffff', 0), line('yellow', '#ffff00', 10), line('seven', '#e6edf3', 20));
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, view('light'));
    const strokes = strokesOf(calls);
    expect(strokes).toContain(screenInkColor('#ffffff', 'light'));
    expect(strokes).toContain(screenInkColor('#ffff00', 'light'));
    expect(strokes).toContain('#111827');
    // graatoner-laerred-01: white follows colour 7 on the light canvas; yellow keeps its own shade.
    expect(screenInkColor('#ffffff', 'light')).toBe('#111827');
    expect(new Set([screenInkColor('#ffff00', 'light'), '#111827']).size).toBe(2);
    expect(strokes).not.toContain('#ffffff');
  });
});

describe('greys in blocks get the screen ink once (graatoner-laerred-01)', () => {
  const greyBlock = () => {
    const doc = createBlankDocument('Grey block', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.blocks['G'] = { name: 'G', basePoint: { x: 0, y: 0 }, entities: [line('child', 'BYBLOCK', 0), line('own', '#696969', 5)] };
    // A nested insert that inherits the colour (BYBLOCK) as well.
    doc.blocks['OUTER'] = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [
      { ...props('inner', 'BYBLOCK'), type: 'insert', blockName: 'G', position: { x: 0, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 } as unknown as CadEntity,
    ] };
    const insert = { ...props('ins', '#505050'), type: 'insert', blockName: 'G', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as unknown as CadEntity;
    const outer = { ...props('outer', '#505050'), type: 'insert', blockName: 'OUTER', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as unknown as CadEntity;
    doc.entities.push(insert, outer);
    return doc;
  };

  it.each(['dark', 'light'] as const)('%s: a BYBLOCK child of a grey insert is drawn like the insert colour, also while hovered', (theme) => {
    const shown = screenInkColor('#505050', theme);
    expect(shown).not.toBe('#505050');
    for (const over of [{}, { hoveredId: 'ins' }, { hoveredId: 'outer' }]) {
      const { ctx, calls } = recorder();
      renderCadScene(ctx, 800, 600, greyBlock(), view(theme, over));
      renderCadOverlay(ctx, 800, 600, greyBlock(), view(theme, over));
      const strokes = strokesOf(calls);
      expect(strokes, JSON.stringify(over)).toContain(shown);
      expect(strokes, JSON.stringify(over)).toContain(screenInkColor('#696969', theme));
      expect(strokes, JSON.stringify(over)).not.toContain(screenInkColor(shown, theme));
    }
  });
});

describe('greys in a loaded Xref (graatoner-laerred-01)', () => {
  it.each(['dark', 'light'] as const)('%s: Xref lines get the same screen ink and stay faded', (theme) => {
    const doc = createBlankDocument('Xref greys', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    const greys = ['#000000', '#333333', '#828282', '#ffffff'];
    doc.entities.push({ ...props('xr', 'BYLAYER'), type: 'xref', name: 'REF', fileName: 'ref.dxf', position: { x: 0, y: 0 },
      scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.65, loaded: true, entities: greys.map((c, i) => line(`x${i}`, c, i * 8)) } as unknown as CadEntity);
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, view(theme));
    const strokes = calls.filter((c) => c.name === 'stroke');
    for (const c of greys) {
      const shown = strokes.find((s) => s.stroke === screenInkColor(c, theme));
      expect(shown, `${c} → ${screenInkColor(c, theme)}`).toBeTruthy();
      expect(shown!.alpha).toBeLessThan(1);
    }
  });
});

describe('paper, plot preview and files keep the colours themselves', () => {
  it('a black object on a sheet is drawn black', () => {
    const doc = blackDrawing();
    const layout = doc.layouts[0];
    layout.paperEntities = [line('onsheet', '#000000', 10)];
    doc.activeSpace = layout.id;
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, view('dark'));
    expect(strokesOf(calls)).toContain('#000000');
    expect(strokesOf(calls)).not.toContain(screenInkColor('#000000', 'dark'));
  });

  it('the plot preview prints black as black', () => {
    const doc = blackDrawing();
    const { ctx, calls } = recorder();
    renderPlotPreview(ctx, 800, 600, doc, { ...doc.layouts[0], scale: 0 });
    expect(strokesOf(calls)).toContain('#000000');
    expect(strokesOf(calls)).not.toContain(screenInkColor('#000000', 'dark'));
  });

  it('SVG export keeps black, also after the screen was drawn', () => {
    const doc = blackDrawing();
    renderCadScene(recorder().ctx, 800, 600, doc, view('dark'));
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('#000000');
    expect(svg).not.toContain(screenInkColor('#000000', 'dark'));
  });
});

describe('image: underlay or full strength', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const withImage = (underlay?: boolean): CadDocument => {
    const doc = createBlankDocument('Photo', 'mm');
    doc.camera = { x: 0, y: 0, zoom: 2 };
    doc.entities.push({ ...props('img', 'BYLAYER'), type: 'image', position: { x: -80, y: -50 }, width: 160, height: 100, rotation: 0,
      opacity: 0.85, dataUrl: PNG, name: 'logo.png', ...(underlay === undefined ? {} : { underlay }) } as ImageEntity);
    return doc;
  };
  const frameAlpha = (calls: Call[]) => calls.filter((c) => c.name === 'strokeRect' && c.args[2] === 320).map((c) => c.alpha);

  it('a new or older image is an underlay: 40 % on screen', () => {
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, withImage(), view('dark'));
    expect(frameAlpha(calls)[0]).toBeCloseTo(0.85 * SCREEN_IMAGE_DIM, 9);
  });

  it('with "Show as underlay" off the image is drawn at its own opacity on screen', () => {
    for (const theme of ['dark', 'light'] as const) {
      const { ctx, calls } = recorder();
      renderCadScene(ctx, 800, 600, withImage(false), view(theme));
      expect(frameAlpha(calls)[0]).toBeCloseTo(0.85, 9);
    }
  });

  it('the choice is saved in .f2d and read back; a missing value stays an underlay', () => {
    const back = deserializeProject(serializeProject(withImage(false)));
    expect((back.entities[0] as ImageEntity).underlay).toBe(false);
    const old = deserializeProject(serializeProject(withImage()));
    expect((old.entities[0] as ImageEntity).underlay).toBeUndefined();
  });
});

describe('inch and foot dimensions at drawing extents', () => {
  for (const units of ['in', 'ft', 'mm'] as const) {
    it(`keeps long spans readable on the model screen only in imperial units (${units})`, () => {
      const doc = createBlankDocument('Frame', units);
      const n = units === 'ft' ? 16 : 192;
      doc.camera = { x: n / 2, y: 0, zoom: 480 / n };
      doc.entities = [{
        ...props('span', '#ffffff'), type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 },
        p2: { x: n, y: 0 }, textPos: { x: n / 2, y: n / 10 },
        styleOverrides: { textHeight: n / 1536, unitFormat: 4, precision: 4, linearFactor: 192 / n, zeroSuppression: 1 },
      }];
      const label = `16'-0"`;
      const fonts = (plot = false) => {
        const { ctx, calls } = recorder();
        if (plot) renderPlotPreview(ctx, 800, 600, doc, { ...doc.layouts[0], scale: 0 });
        else renderCadScene(ctx, 800, 600, doc, view('dark'));
        return calls.filter(c => c.name === 'fillText' && c.args[0] === label)
          .map(c => Number(c.font.match(/([.0-9]+)px/)?.[1]));
      };
      expect(fonts()).toEqual(units === 'mm' ? [] : [15]);
      expect(fonts(true).every(px => px < 15)).toBe(true);
      const zoom = doc.camera.zoom;
      const labelPoint = { x: n / 2, y: n / 10 + 11 / zoom };
      // Only a screen pick gets the enlarged label. Plot, export and snap geometry stay exact.
      expect(pickBestEntity(doc, labelPoint, 8 / zoom)).toBeNull();
      expect(pickBestEntity(doc, labelPoint, 8 / zoom, undefined, false, false, zoom)?.id)
        .toBe(units === 'mm' ? undefined : 'span');
      expect(pickBestEntity(doc, { ...labelPoint, y: n / 10 + 19 / zoom }, 8 / zoom, undefined, false, false, zoom)).toBeNull();
      doc.camera.zoom /= 100;
      expect(fonts()).toEqual([]);
    });
  }
});
