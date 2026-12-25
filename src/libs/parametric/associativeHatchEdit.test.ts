import { describe, expect, it } from 'vitest';
import type { Point2D } from '@geom/index';
import { createBlankDocument, getEntityMetrics, makeBaseProps, type CadDocument, type HatchEntity } from '@core/index';
import { runnerResultLine } from '../core/runnerResultText';
import { SUPPORTED_APP_LANGUAGES } from '../core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { syncAssociativeHatches } from './associative';

// skravering-areal-01 A3 (finde-fejl G2): a hatch must never change shape without a word. When the hatch itself is
// moved, rotated, scaled or mirrored but one of its boundaries stays in place (locked, frozen, off or simply not
// selected), AutoCAD keeps the hatch where the user put it and removes its associativity. Desk2D does the same and
// says so. Boundary-only edits still drag the hatch along (unchanged).

type Setup = { doc: CadDocument; squareId: string; circleId: string; hatch: HatchEntity };

function setup(layerState: 'locked' | 'frozen' | 'off' | 'normal' = 'locked'): Setup {
  const doc = createBlankDocument();
  doc.layers = [...doc.layers, { ...doc.layers[0], name: 'L', locked: false, frozen: false, visible: true }];
  const square = {
    ...makeBaseProps(doc), type: 'polyline' as const, closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
  };
  const circle = { ...makeBaseProps(doc), layer: 'L', type: 'circle' as const, center: { x: 50, y: 50 }, radius: 20 };
  doc.entities = [square, circle];
  const started = startCommand('HATCH', doc, new Set());
  const made = handleCommandPoint(started.nextState!, { x: 10, y: 10 }, doc, 0.01).docPatch!(doc);
  const hatch = made.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
  expect(hatch.loops).toHaveLength(2);
  expect(hatch.associativeIds).toEqual([square.id, circle.id]);
  made.layers = made.layers.map((l) => l.name !== 'L' ? l
    : { ...l, locked: layerState === 'locked', frozen: layerState === 'frozen', visible: layerState !== 'off' });
  return { doc: made, squareId: square.id, circleId: circle.id, hatch };
}

/** One command, then the same associative sync App.tsx runs on the result (prev = the document before the edit). */
function run(doc: CadDocument, name: string, ids: string[], steps: Array<Point2D | string>) {
  let state: ActiveCommandState | null = startCommand(name, doc, new Set(ids)).nextState!;
  let patch: ((d: CadDocument) => CadDocument) | undefined;
  for (const step of steps) {
    const r: ReturnType<typeof handleCommandPoint> = typeof step === 'string' ? handleCommandInput(state!, step, doc, null, 0) : handleCommandPoint(state!, step, doc, 0.01);
    if (r.docPatch) patch = r.docPatch;
    state = r.nextState;
    if (!state) break;
  }
  expect(patch, `${name} produced no edit`).toBeDefined();
  const detached: string[] = [];
  const next = syncAssociativeHatches(patch!(doc), doc, (e) => detached.push(e.id));
  return { next, detached, hatch: next.entities.find((e): e is HatchEntity => e.type === 'hatch')! };
}

const box = (loop: readonly Point2D[]) => ({
  minX: Math.min(...loop.map((p) => p.x)), maxX: Math.max(...loop.map((p) => p.x)),
  minY: Math.min(...loop.map((p) => p.y)), maxY: Math.max(...loop.map((p) => p.y)),
});
const centre = (loop: readonly Point2D[]) => { const b = box(loop); return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };
const areaOf = (s: { doc: CadDocument }, h: HatchEntity) => getEntityMetrics(h, s.doc).area!;
const unlocked = (s: Setup) => s.doc.entities.filter((e) => e.id !== s.circleId).map((e) => e.id);

describe('associative hatch keeps its hole when a boundary stays behind (A3)', () => {
  it('J: hole boundary on a locked layer, select all, MOVE 0,200', () => {
    const s = setup('locked');
    const before = areaOf(s, s.hatch);
    const { hatch, detached } = run(s.doc, 'MOVE', unlocked(s), [{ x: 0, y: 0 }, { x: 0, y: 200 }]);
    expect(hatch.loops).toHaveLength(2);
    expect(box(hatch.loops[0])).toEqual({ minX: 0, maxX: 100, minY: 200, maxY: 300 });
    expect(centre(hatch.loops[1]).x).toBeCloseTo(50, 9);
    expect(centre(hatch.loops[1]).y).toBeCloseTo(250, 9);
    expect(areaOf(s, hatch)).toBeCloseTo(before, 6);
    expect(hatch.associativeIds).toBeUndefined();
    expect(hatch.associativeBoundary).toBeUndefined();
    expect(detached).toEqual([s.hatch.id]);
  });

  it.each(['frozen', 'off'] as const)('L: hole boundary on a %s layer behaves the same', (state) => {
    const s = setup(state);
    const { hatch, detached } = run(s.doc, 'MOVE', unlocked(s), [{ x: 0, y: 0 }, { x: 0, y: 200 }]);
    expect(hatch.loops).toHaveLength(2);
    expect(centre(hatch.loops[1]).y).toBeCloseTo(250, 9);
    expect(detached).toEqual([s.hatch.id]);
  });

  it.each([
    ['ROTATE 90', 'ROTATE', [{ x: 0, y: 0 }, '90'], { x: -50, y: 50 }, 1],
    ['SCALE 2', 'SCALE', [{ x: 0, y: 0 }, '2'], { x: 100, y: 100 }, 4],
    ['MIRROR (erase source Y)', 'MIRROR', [{ x: 0, y: 0 }, { x: 0, y: 10 }, 'Y'], { x: -50, y: 50 }, 1],
  ] as const)('K: %s keeps the hole where the hatch went', (_n, name, steps, holeCentre, areaFactor) => {
    const s = setup('locked');
    const before = areaOf(s, s.hatch);
    const { hatch, detached } = run(s.doc, name, unlocked(s), [...steps]);
    expect(hatch.loops).toHaveLength(2);
    const c = centre(hatch.loops[1]);
    expect(c.x).toBeCloseTo(holeCentre.x, 6);
    expect(c.y).toBeCloseTo(holeCentre.y, 6);
    expect(areaOf(s, hatch)).toBeCloseTo(before * areaFactor, 4);
    expect(detached).toEqual([s.hatch.id]);
  });

  it('K: MIRROR (erase source N) makes a copy that keeps its hole; the locked circle is not tied to it', () => {
    const s = setup('locked');
    const before = areaOf(s, s.hatch);
    const { next, detached } = run(s.doc, 'MIRROR', unlocked(s), [{ x: 0, y: 0 }, { x: 0, y: 10 }, 'N']);
    const copy = next.entities.find((e): e is HatchEntity => e.type === 'hatch' && e.id !== s.hatch.id)!;
    expect(copy.loops).toHaveLength(2);
    expect(centre(copy.loops[1]).x).toBeCloseTo(-50, 6);
    expect(areaOf(s, copy)).toBeCloseTo(before, 4);
    expect(copy.associativeIds?.[1]).toBeNull();
    expect(detached).toEqual([]);
  });

  it('M: STRETCH of the right edge keeps the hole and the association', () => {
    const s = setup('locked');
    const { hatch, detached } = run(s.doc, 'STRETCH', [], [{ x: 90, y: -10 }, { x: 110, y: 110 }, { x: 0, y: 0 }, { x: 20, y: 0 }]);
    expect(hatch.loops).toHaveLength(2);
    expect(box(hatch.loops[0]).maxX).toBeCloseTo(120, 9);
    expect(centre(hatch.loops[1]).x).toBeCloseTo(50, 9);
    expect(detached).toEqual([]);
    expect(hatch.associativeIds).toEqual([s.squareId, s.circleId]);
  });

  it('N: MOVE of the hatch alone really moves it (G3)', () => {
    const s = setup('normal');
    const { hatch, detached } = run(s.doc, 'MOVE', [s.hatch.id], [{ x: 0, y: 0 }, { x: 200, y: 0 }]);
    expect(box(hatch.loops[0])).toEqual({ minX: 200, maxX: 300, minY: 0, maxY: 100 });
    expect(hatch.loops).toHaveLength(2);
    expect(detached).toEqual([s.hatch.id]);
  });

  it('O: moving only the boundaries still drags the hatch along', () => {
    const s = setup('normal');
    const { hatch, detached } = run(s.doc, 'MOVE', [s.squareId, s.circleId], [{ x: 0, y: 0 }, { x: 0, y: 200 }]);
    expect(box(hatch.loops[0])).toEqual({ minX: 0, maxX: 100, minY: 200, maxY: 300 });
    expect(centre(hatch.loops[1]).y).toBeCloseTo(250, 9);
    expect(detached).toEqual([]);
    expect(hatch.associativeIds).toEqual([s.squareId, s.circleId]);
  });

  it('P: moving only the hole circle moves the hole', () => {
    const s = setup('normal');
    const { hatch, detached } = run(s.doc, 'MOVE', [s.circleId], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(centre(hatch.loops[1]).x).toBeCloseTo(60, 9);
    expect(detached).toEqual([]);
  });

  it('moving everything (nothing locked) keeps the association', () => {
    const s = setup('normal');
    const { hatch, detached } = run(s.doc, 'MOVE', s.doc.entities.map((e) => e.id), [{ x: 0, y: 0 }, { x: 0, y: 200 }]);
    expect(hatch.loops).toHaveLength(2);
    expect(detached).toEqual([]);
    expect(hatch.associativeIds).toEqual([s.squareId, s.circleId]);
  });

  it('without the previous document the sync is unchanged (boundary wins)', () => {
    const s = setup('normal');
    const moved = { ...s.doc, entities: s.doc.entities.map((e) => e.id === s.hatch.id && e.type === 'hatch'
      ? { ...e, loops: e.loops.map((l) => l.map((p) => ({ x: p.x + 200, y: p.y }))) } : e) };
    const hatch = syncAssociativeHatches(moved).entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(box(hatch.loops[0]).minX).toBe(0);
  });

  it('the notice is shown in every UI language', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      for (const n of [1, 3]) {
        const line = `HATCH: ${n} hatch(es) kept their new shape and are no longer associative: a boundary stayed in place (locked, frozen, off or not selected).`;
        const shown = runnerResultLine(line, lang);
        expect(shown, `${lang} ${n}`).not.toBeNull();
        expect(shown).not.toBe(line);
        if (n === 3) expect(shown).toContain('3');
      }
    }
  });
});
