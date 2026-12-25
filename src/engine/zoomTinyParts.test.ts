import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, resolveCommandName, type CadDocument, type CadEntity } from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { loadAppLanguage } from '@core/i18n';
import {
  atCoordinateLimit, clampModelZoom, coordinateStep, fitViewToBox, isPointWindow, maxSteadyZoom, maxSteadyZoomAt,
} from '@core/viewLimits';
import { MAX_CAMERA_ZOOM } from '@core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

// zoom-meget-smaa-dele-01 (K4): a 0.05 and a 0.001 part must zoom up whatever the zoom is now.
const BASE = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
function docWith(...entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('zoom', 'mm');
  return { ...doc, entities };
}
const rect = (id: string, x: number, y: number, w: number, h: number): CadEntity => ({
  ...BASE, id, type: 'polyline', closed: true,
  vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
} as CadEntity);

/** pickTol as the canvas passes it: 10 px at the current zoom. */
const tolAt = (zoom: number) => 10 / zoom;

function zoomWindow(doc: CadDocument, a: { x: number; y: number }, b: { x: number; y: number }, viewZoom: number) {
  const start = startCommand('ZOOM', doc, new Set()).nextState!;
  const first = handleCommandPoint(start, a, doc, tolAt(viewZoom)).nextState!;
  return handleCommandPoint(first, b, doc, tolAt(viewZoom));
}

describe('ZOOM W on tiny parts (one lower bound, not tied to the current zoom)', () => {
  const doc = docWith(rect('a', 0, 0, 0.05, 0.02));

  it('zooms to typed corners around a 0.05 part from the start zoom 2 (K4)', () => {
    const res = zoomWindow(doc, { x: -0.03, y: -0.03 }, { x: 0.08, y: 0.05 }, 2);
    expect(res.zoomAction).toEqual({ window: [{ x: -0.03, y: -0.03 }, { x: 0.08, y: 0.05 }] });
    expect(res.logs).toEqual(['Zoomed to window.']);
  });

  it('zooms to a 0.001 window at any current zoom', () => {
    for (const z of [1e-4, 2, 5e4]) {
      const res = zoomWindow(doc, { x: -0.0005, y: -0.0005 }, { x: 0.0015, y: 0.0009 }, z);
      expect(res.zoomAction, `zoom ${z}`).toEqual({ window: [{ x: -0.0005, y: -0.0005 }, { x: 0.0015, y: 0.0009 }] });
    }
  });

  it('still refuses two clicks on the same point, at every zoom', () => {
    for (const z of [1e-4, 2, 5e4, 1e9]) {
      const res = zoomWindow(doc, { x: 3, y: 4 }, { x: 3, y: 4 }, z);
      expect(res.zoomAction, `zoom ${z}`).toBeUndefined();
      expect(res.nextState?.name).toBe('ZOOM');
      expect(res.logs?.[0]).toMatch(/too small/);
    }
    // Also far from 0,0, where neighbouring numbers are 1e-6 apart.
    const far = zoomWindow(doc, { x: 6e9, y: 6e9 }, { x: 6e9, y: 6e9 }, 2);
    expect(far.zoomAction).toBeUndefined();
  });

  it('accepts a window that is a line (height 0): it fits on the width', () => {
    const res = zoomWindow(doc, { x: 0, y: 0 }, { x: 0.05, y: 0 }, 2);
    expect(res.zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 0.05, y: 0 }] });
  });

  it('keeps the Paper Space rule (windows over 8 sheet units)', () => {
    const paper = { ...doc, activeSpace: 'layout-1' } as CadDocument;
    const res = zoomWindow(paper, { x: 0, y: 0 }, { x: 5, y: 5 }, 2);
    expect(res.zoomAction).toBeUndefined();
  });
});

describe('ZOOM Object and ZOOM Previous', () => {
  const doc = docWith(rect('a', 0, 0, 0.05, 0.02), rect('big', -500, -500, 1000, 1000));

  it('ZOOM O with a selection zooms to it directly (noun-first)', () => {
    const start = startCommand('ZOOM', doc, new Set(['a'])).nextState!;
    expect(start.prompt).toContain('Object');
    const res = handleCommandInput(start, 'O', doc, null, 5);
    expect(res.nextState).toBeNull();
    expect(res.zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 0.05, y: 0.02 }] });
  });

  it('ZOOM O without a selection asks for objects, then zooms on Enter (verb-first)', () => {
    const start = startCommand('ZOOM', doc, new Set()).nextState!;
    const pick = handleCommandInput(start, 'OBJECT', doc, null, 5).nextState!;
    expect(pick.mode).toBe('SELECT');
    const none = handleCommandInput(pick, '', doc, null, 5);
    expect(none.zoomAction).toBeUndefined();
    expect(none.nextState?.mode).toBe('SELECT');
    const picked = handleCommandPoint(pick, { x: 0.05, y: 0.01 }, doc, 0.001).nextState!;
    expect(picked.entityIds).toEqual(['a']);
    const res = handleCommandInput(picked, '', doc, null, 5);
    expect(res.nextState).toBeNull();
    expect(res.zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 0.05, y: 0.02 }] });
  });

  it('ZOOM P asks for the previous view', () => {
    const start = startCommand('ZOOM', doc, new Set()).nextState!;
    expect(start.prompt).toContain('Previous');
    for (const word of ['P', 'previous']) {
      const res = handleCommandInput(start, word, doc, null, 5);
      expect(res.nextState).toBeNull();
      expect(res.zoomAction).toBe('previous');
    }
  });
});

describe('ZOOM texts', () => {
  const LANGS = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;
  beforeAll(async () => { await Promise.all(LANGS.map((l) => loadAppLanguage(l))); });
  it('resolves one-line ZOOM P / ZOOM O and keeps E, A, W and factors', () => {
    for (const t of ['ZOOM P', 'Z P', 'ZOOM PREVIOUS', 'ZOOM O', 'z object', 'ZOOM 2X']) expect(resolveCommandName(t), t).toBe('ZOOM');
    expect(resolveCommandName('ZOOM E')).toBe('ZE');
    expect(resolveCommandName('ZOOM W')).toBe('ZW');
  });

  it('shows the new prompt and lines in every language', () => {
    const lines = ['Zoomed to the selected objects.', 'ZOOM: Select at least one object. Esc cancels.', 'Zoomed to the previous view.',
      'ZOOM: No previous view.', 'ZOOM: The selected objects have no extents to zoom to.',
      'ZOOM: Zoomed as close as the coordinates allow this far from 0,0. To zoom further, move the drawing nearer to 0,0.'];
    for (const lang of LANGS) {
      for (const line of lines) expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
      const start = startCommand('ZOOM', docWith(), new Set()).nextState!;
      expect(commandPrompt(start, lang), lang).not.toContain('Specify');
      expect(commandPrompt({ prompt: 'ZOOM Select objects to zoom to, then press Enter:' }, lang), lang).toMatch(/^ZOOM .*Enter/);
    }
    expect(commandPrompt(startCommand('ZOOM', docWith(), new Set()).nextState!, 'de')).toContain('Objekt');
  });
});

describe('view limits (facit)', () => {
  it('coordinate step and steady zoom match the facit table', () => {
    expect(coordinateStep(0.001)).toBe(2 ** -52);
    expect(coordinateStep(6e6)).toBe(2 ** -30);
    expect(maxSteadyZoom(1000)).toBe(MAX_CAMERA_ZOOM);
    expect(maxSteadyZoom(6e6)).toBeCloseTo(0.25 * 2 ** 30, 3);
    expect(maxSteadyZoom(6e9)).toBe(0.25 * 2 ** 20);
    expect(maxSteadyZoomAt({ x: 500000, y: 6e9 })).toBe(262144);
  });

  it('fits the facit cases in a 1000 × 600 px pane', () => {
    const fit = (minX: number, minY: number, maxX: number, maxY: number, f: number) => fitViewToBox({ minX, minY, maxX, maxY }, 1000, 600, f)!;
    expect(fit(0, 0, 0.05, 0.02, 0.85).zoom).toBeCloseTo(17000, 6);          // A1
    expect(fit(-0.03, -0.03, 0.08, 0.05, 0.92).zoom).toBeCloseTo(6900, 6);    // A2
    expect(fit(0, 0, 0.05, 0.02, 0.92).zoom).toBeCloseTo(18400, 6);          // A4
    expect(fit(0, 0, 0.001, 0.0004, 0.85).zoom).toBeCloseTo(850000, 3);      // B1
    expect(fit(-0.0005, -0.0005, 0.0015, 0.0009, 0.92).zoom).toBeCloseTo(600 / 0.0014 * 0.92, 3); // B2
    expect(fit(500000, 6e6, 500000.001, 6e6 + 0.0004, 0.85).zoom).toBeCloseTo(850000, -1); // C2: under the limit
    const c3 = fit(500000, 6e9, 500000.001, 6e9 + 0.0004, 0.85);              // C3: the limit applies
    expect(c3.zoom).toBe(262144);
    expect(c3.limited).toBe(true);
    expect(fit(500000, 6e6, 500000.001, 6e6 + 0.0004, 0.85).limited).toBe(false);
    expect(atCoordinateLimit(c3.zoom, c3)).toBe(true);
    expect(fit(0, 0, 0.05, 0, 0.92).zoom).toBeCloseTo(18400, 6);             // D2: a line fits on its length
    expect(fit(0, 0, 5e6, 3e6, 0.85).zoom).toBeCloseTo(1.7e-4, 12);          // G1: 5 km × 3 km
    expect(fitViewToBox({ minX: 3, minY: 4, maxX: 3, maxY: 4 }, 1000, 600, 0.85)).toBeNull();
  });

  it('a point window is refused and nothing else is', () => {
    expect(isPointWindow({ x: 1, y: 1 }, { x: 1, y: 1 })).toBe(true);
    expect(isPointWindow({ x: 6e9, y: 0 }, { x: 6e9 + 2 ** -20, y: 0 })).toBe(true);
    expect(isPointWindow({ x: 0, y: 0 }, { x: 1e-9, y: 0 })).toBe(false);
    expect(isPointWindow({ x: 0, y: 0 }, { x: 0, y: 0.001 })).toBe(false);
  });

  it('clamps zoom to the steady limit far from 0,0 only', () => {
    expect(clampModelZoom(1e9, { x: 0, y: 0 })).toBe(1e9);
    expect(clampModelZoom(1e9, { x: 0, y: 6e9 })).toBe(262144);
    expect(atCoordinateLimit(MAX_CAMERA_ZOOM, { x: 0, y: 0 })).toBe(false);
  });
});
