import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/index';
import { renderCadOverlay } from './canvasRenderer';

// simplify-tolerance-01: the new line of the Simplify Curves preview must stand out from the old line. A thin dashed
// ghost on top of a dashed (selected) or jagged old line was not visible in the before/after film, so the preview is
// drawn as a solid, thicker line.
function ghostStrokes(activeCommand: string | null): { dashed: boolean; width: number }[] {
  const doc = createBlankDocument();
  doc.settings.gridVisible = false;
  doc.camera = { x: 30, y: 20, zoom: 8 };
  const ghost = {
    id: 'g', type: 'polyline', layer: '0', color: '#12ab34', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }],
  } as unknown as CadEntity;
  const strokes: { dashed: boolean; width: number }[] = [];
  let dash: number[] = [];
  const stack: number[][] = [];
  let moved = 0;
  const target: Record<string, unknown> = {
    beginPath() { moved = 0; },
    moveTo() { moved++; },
    lineTo() { moved++; },
    setLineDash(d: number[]) { dash = d; },
    save() { stack.push(dash); },
    restore() { dash = stack.pop() ?? []; },
    stroke() {
      // the ghost is a 4-corner outline; only count strokes of that shape (axes and grid are 2-point lines)
      if (moved >= 4) strokes.push({ dashed: dash.length > 0, width: target.lineWidth as number });
    },
    measureText() { return { width: 0 }; },
  };
  const ctx = new Proxy(target, {
    get: (t, k) => (k in t ? t[k as string] : () => {}),
    set: (t, k, v) => { t[k as string] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  renderCadOverlay(ctx, 1280, 720, doc, {
    selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [ghost],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand, theme: 'dark', showCrosshair: false,
  });
  return strokes;
}

describe('Simplify Curves preview line', () => {
  it('is drawn solid and at least 2.4 px wide, unlike the usual dashed ghost', () => {
    const usual = ghostStrokes('MOVE');
    expect(usual.length).toBeGreaterThan(0);
    expect(usual.every((s) => s.dashed)).toBe(true);
    const simplify = ghostStrokes('SIMPLIFYCURVES');
    expect(simplify.length).toBeGreaterThan(0);
    expect(simplify.every((s) => !s.dashed && s.width >= 2.4)).toBe(true);
  });
});
