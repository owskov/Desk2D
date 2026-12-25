import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type ImageEntity, type LineEntity } from '@core/index';
import { formatImageLength, imageHeightForWidth, isImageStretched } from '@core/imageSize';
import {
  getRasterImageReadyRev,
  renderCadOverlay,
  renderCadScene,
  renderPlotPreview,
  SCREEN_IMAGE_DIM,
  subscribeRasterImageReady,
} from './canvasRenderer';

// billede-underlag-01: a raster image keeps its pixel ratio, and lines drawn over it stay visible on screen.

interface Call { name: string; args: unknown[]; alpha: number }

/** A 2D context that records every call with the globalAlpha in force at that moment. */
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
      if (key === 'measureText') return (t: string) => ({ width: String(t).length * 6 });
      if (key === 'getLineDash') return () => [];
      if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') {
        return () => ({ addColorStop: () => undefined });
      }
      return (...args: unknown[]) => { calls.push({ name: key, args, alpha: Number(state.globalAlpha) }); };
    },
    set(_t, key: string, value) { state[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function drawingWithImage(): { doc: CadDocument; image: ImageEntity } {
  const doc = createBlankDocument('Plan', 'mm');
  doc.camera = { x: 0, y: 0, zoom: 2 };
  const image: ImageEntity = {
    id: 'img', type: 'image', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1,
    position: { x: -80, y: -54 }, width: 160, height: imageHeightForWidth(160, 1400, 950), rotation: 0,
    opacity: 0.85, dataUrl: PNG, name: 'plan.png',
  } as ImageEntity;
  const line: LineEntity = {
    id: 'wall', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1,
    p1: { x: -60, y: 10 }, p2: { x: 60, y: 10 },
  } as LineEntity;
  doc.entities.push(image, line);
  return { doc, image };
}

const overlayState = (hoveredId: string | null, theme: 'dark' | 'light' = 'dark') => ({
  theme, selectedIds: new Set<string>(), hoveredId, hoveredGrip: null, activeGrip: null, previewEntities: [],
  rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
  basePoint: null, activeCommand: null, showCrosshair: false,
});

/** The image frame (drawn while the picture is decoding, as under Node) is a strokeRect of the image size. */
const imageFrames = (calls: Call[]) => calls.filter((c) => c.name === 'strokeRect' && c.args[2] === 320);

describe('image size keeps the pixel ratio', () => {
  it('1400×950 px at width 160 is 160 × 108.571428…, not 109', () => {
    const h = imageHeightForWidth(160, 1400, 950);
    expect(h).toBeCloseTo(108.5714285714, 9);
    expect(h / 160).toBeCloseTo(950 / 1400, 12);
    expect(formatImageLength(160)).toBe('160');
    expect(formatImageLength(h)).toBe('108.5714');
    // The same number as the Properties field shows (it rounds to 4 decimals).
    expect(formatImageLength(h)).toBe(String(Number(h.toFixed(4))));
  });

  it('tells a stretched image from one with its own ratio', () => {
    expect(isImageStretched({ width: 160, height: 109 }, 1400, 950)).toBe(true);
    expect(isImageStretched({ width: 160, height: imageHeightForWidth(160, 1400, 950) }, 1400, 950)).toBe(false);
    expect(isImageStretched({ width: 160, height: 108.5714 }, 1400, 950)).toBe(false);
    expect(isImageStretched({ width: 160, height: 109 }, 0, 950)).toBe(false);
  });
});

describe('lines stay visible over an image on screen', () => {
  it.each(['dark', 'light'] as const)('Model Space (%s) shows the image at 40 % of its opacity', (theme) => {
    const { doc } = drawingWithImage();
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, overlayState(null, theme));
    const frames = imageFrames(calls);
    expect(frames.length).toBe(1);
    expect(frames[0].alpha).toBeCloseTo(0.85 * SCREEN_IMAGE_DIM, 9);
    expect(SCREEN_IMAGE_DIM).toBe(0.4);
  });

  it('a lower opacity still shows: 0.3 is drawn lighter than 0.85', () => {
    const { doc, image } = drawingWithImage();
    image.opacity = 0.3;
    const { ctx, calls } = recorder();
    renderCadScene(ctx, 800, 600, doc, overlayState(null));
    expect(imageFrames(calls)[0].alpha).toBeCloseTo(0.12, 9);
  });

  it('hovering the image never paints the picture over the lines again', () => {
    const { doc } = drawingWithImage();
    const { ctx, calls } = recorder();
    renderCadOverlay(ctx, 800, 600, doc, overlayState('img'));
    // Only the highlight frame, fully opaque, and no picture or placeholder text.
    const frames = imageFrames(calls);
    expect(frames.length).toBe(1);
    expect(frames[0].alpha).toBe(1);
    expect(calls.some((c) => c.name === 'drawImage')).toBe(false);
    expect(calls.some((c) => c.name === 'fillText' && c.args[0] === 'plan.png')).toBe(false);
  });

  it('the plot preview keeps the opacity of the drawing (print and PDF are unchanged)', () => {
    const { doc } = drawingWithImage();
    const layout = { ...doc.layouts[0], scale: 0 };
    const { ctx, calls } = recorder();
    renderPlotPreview(ctx, 800, 600, doc, layout);
    const alphas = calls.filter((c) => c.name === 'strokeRect' || c.name === 'fillText')
      .filter((c) => c.name !== 'fillText' || c.args[0] === 'plan.png').map((c) => c.alpha);
    expect(alphas).toContain(0.85);
    expect(alphas).not.toContain(0.85 * SCREEN_IMAGE_DIM);
  });
});

describe('async raster image decode triggers a canvas redraw', () => {
  it.each([
    ['PNG', 'data:image/png;base64,AAAAasyncRedrawPngTest1234='],
    ['JPEG', 'data:image/jpeg;base64,AAAAasyncRedrawJpgTest1234='],
  ])('notifies subscribers when a newly cached %s finishes loading so the next render draws it', (_label, dataUrl) => {
    const prevImage = (globalThis as { Image?: unknown }).Image;
    const created: Array<{ src: string; complete: boolean; naturalWidth: number; onload: (() => void) | null }> = [];
    class FakeImage {
      src = '';
      complete = false;
      naturalWidth = 0;
      onload: (() => void) | null = null;
      constructor() {
        created.push(this);
      }
    }
    (globalThis as { Image?: unknown }).Image = FakeImage;
    const revBefore = getRasterImageReadyRev();
    let notifications = 0;
    const unsub = subscribeRasterImageReady(() => { notifications += 1; });
    try {
      const { doc, image } = drawingWithImage();
      image.dataUrl = dataUrl;
      const first = recorder();
      renderCadScene(first.ctx, 800, 600, doc, overlayState(null));
      expect(first.calls.some((c) => c.name === 'drawImage')).toBe(false);
      expect(created.length).toBe(1);
      expect(typeof created[0].onload).toBe('function');

      // Simulate async image decode completing: subscribers must be notified immediately.
      created[0].complete = true;
      created[0].naturalWidth = 40;
      created[0].onload?.();
      expect(notifications).toBe(1);
      expect(getRasterImageReadyRev()).toBeGreaterThan(revBefore);

      const second = recorder();
      renderCadScene(second.ctx, 800, 600, doc, overlayState(null));
      expect(second.calls.some((c) => c.name === 'drawImage')).toBe(true);
    } finally {
      unsub();
      if (prevImage === undefined) delete (globalThis as { Image?: unknown }).Image;
      else (globalThis as { Image?: unknown }).Image = prevImage;
    }
  });
});
