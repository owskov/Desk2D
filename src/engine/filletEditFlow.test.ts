// bank-f-049: FILLET and CHAMFER on a Rect by two edges, the Polyline option keeps the tool, and refusals are shown on
// the canvas (notice). Only existing engine calls are used, so each test also runs (and fails) on the code before.
// Esc and the corner geometry: filletEscape.test.ts.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { CadDocument, PolylineEntity } from '@core/types';
import type { Point2D } from '@geom/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { catalogPrompt } from '@core/commandPromptText';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type CommandActionResult } from './commandRunner';

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;

/** A 150×100 Rect (closed polyline), drawn from (0,0) counter-clockwise, as in User Test r2. */
function rectDoc(extra: Partial<PolylineEntity> = {}): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [{
    ...makeBaseProps(doc), id: 'rect', type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }],
    ...extra,
  } as PolylineEntity];
  return doc;
}
const BOTTOM = { x: 75, y: 0 };
const RIGHT = { x: 150, y: 50 };
const TOP = { x: 75, y: 100 };
const LEFT = { x: 0, y: 50 };
const rect = (d: CadDocument) => d.entities.find((e): e is PolylineEntity => e.id === 'rect')!;

function run(cmd: 'FILLET' | 'CHAMFER', doc: CadDocument, p1: Point2D, p2: Point2D) {
  const start = startCommand(cmd, doc, new Set()).nextState!;
  const first = handleCommandPoint(start, p1, doc, 0.5);
  const second = handleCommandPoint(first.nextState!, p2, doc, 0.5);
  return { first, second, doc: second.docPatch ? second.docPatch(doc) : doc };
}
const withRadius = (doc: CadDocument, r: number) => ({ ...doc, settings: { ...doc.settings, filletRadius: r } });

describe('bank-f-049 #1: a Rect is rounded by clicking two of its edges', () => {
  it('rounds only the corner between the bottom and right edge, and FILLET keeps going', () => {
    const doc = withRadius(rectDoc(), 10);
    const { first, second, doc: after } = run('FILLET', doc, BOTTOM, RIGHT);
    // Before: "FILLET: Click a Line or Arc entity (or choose Polyline option)." and no pick.
    expect(first.logs ?? []).toEqual([]);
    expect(first.nextState?.step).toBe(1);
    expect(first.nextState?.prompt).toBe('FILLET (R=10) Select second edge of the same polyline:');
    expect(second.pushUndo).toBe(true);
    const v = rect(after).vertices;
    expect(v).toHaveLength(5);
    // Corner (150,0) becomes the tangent points (140,0) → arc → (150,10); the other corners stay sharp.
    expect(near(v[1].x, 140) && near(v[1].y, 0)).toBe(true);
    expect(Math.abs(v[1].bulge ?? 0)).toBeCloseTo(Math.tan(Math.PI / 8), 6);
    expect(near(v[2].x, 150) && near(v[2].y, 10)).toBe(true);
    expect(v.filter((p) => Math.abs(p.bulge ?? 0) > 1e-9)).toHaveLength(1);
    expect(after.entities).toHaveLength(1);
    expect(second.nextState?.name).toBe('FILLET');
    expect(second.nextState?.step).toBe(0);
    expect(second.logs).toEqual(['FILLET: Applied radius 10.']);
    expect(after.settings.filletRadius).toBe(10);
  });

  it('works in either pick order and across the closing edge of the Rect', () => {
    const doc = withRadius(rectDoc(), 10);
    const a = rect(run('FILLET', doc, LEFT, BOTTOM).doc).vertices;
    const b = rect(run('FILLET', doc, BOTTOM, LEFT).doc).vertices;
    expect(a).toEqual(b);
    expect(a).toHaveLength(5);
    expect(near(a[0].x, 0) && near(a[0].y, 10)).toBe(true);
    expect(near(a[1].x, 10) && near(a[1].y, 0)).toBe(true);
  });

  it('replaces an old rounding, and R=0 makes the corner sharp again (no stray arc)', () => {
    const r10 = run('FILLET', withRadius(rectDoc(), 10), BOTTOM, RIGHT).doc;
    const r20 = run('FILLET', withRadius(r10, 20), BOTTOM, RIGHT).doc;
    const v20 = rect(r20).vertices;
    expect(v20).toHaveLength(5);
    expect(near(v20[1].x, 130) && near(v20[2].y, 20)).toBe(true);
    const sharp = run('FILLET', withRadius(r20, 0), BOTTOM, RIGHT);
    expect(sharp.second.logs).toEqual(['FILLET: Sharp corner created.']);
    expect(rect(sharp.doc).vertices).toEqual(rect(rectDoc()).vertices.map((p) => expect.objectContaining({ x: p.x, y: p.y })));
    expect(rect(sharp.doc).vertices).toHaveLength(4);
  });

  it('says why when nothing can change, and keeps the drawing as it was', () => {
    const same = run('FILLET', withRadius(run('FILLET', withRadius(rectDoc(), 10), BOTTOM, RIGHT).doc, 10), BOTTOM, RIGHT);
    expect(same.second.docPatch).toBeUndefined();
    expect(same.second.logs).toEqual(['FILLET: The corner already has radius 10 — nothing changed.']);
    const alreadySharp = run('FILLET', withRadius(rectDoc(), 0), BOTTOM, RIGHT);
    expect(alreadySharp.second.logs).toEqual(['FILLET: The corner is already sharp — nothing changed.']);
    const tooLarge = run('FILLET', withRadius(rectDoc(), 120), BOTTOM, RIGHT);
    expect(tooLarge.second.docPatch).toBeUndefined();
    expect(tooLarge.second.logs).toEqual(['FILLET: Cannot apply radius 120 — it is too large for these edges.']);
    expect(tooLarge.second.nextState?.step).toBe(0);
    // Opposite edges have no corner: the first pick stays so the user can click the right edge.
    const opposite = run('FILLET', withRadius(rectDoc(), 10), BOTTOM, TOP);
    expect(opposite.second.logs).toEqual(['FILLET: Pick an edge that meets the first one at a corner.']);
    expect(opposite.second.nextState?.step).toBe(1);
    const sameEdge = run('FILLET', withRadius(rectDoc(), 10), BOTTOM, { x: 30, y: 0 });
    expect(sameEdge.second.logs).toEqual(['FILLET: Pick an edge that meets the first one at a corner.']);
  });

  it('still refuses a locked layer and a FIX constraint', () => {
    const locked = rectDoc({ layer: 'LOCK' });
    locked.layers = [...locked.layers, { ...locked.layers[0], name: 'LOCK', locked: true }];
    const start = startCommand('FILLET', locked, new Set()).nextState!;
    // laast-lag-besked-01: the shared message names the layer.
    expect(handleCommandPoint(start, BOTTOM, locked, 0.5).logs).toEqual([
      'FILLET: The object is on the locked layer "LOCK" (read-only). Unlock the layer to edit it.',
    ]);
    const fixed = rectDoc();
    fixed.constraints = [{ id: 'fx', category: 'geometric', kind: 'fix', entityIds: ['rect'] }];
    const res = run('FILLET', withRadius(fixed, 10), BOTTOM, RIGHT);
    expect(res.second.docPatch).toBeUndefined();
    expect(res.second.logs).toEqual(['FILLET: Parametric FIX constraint prevents filleting anchored object.']);
  });

  it('CHAMFER cuts only the corner between two Rect edges, D1 along the first pick', () => {
    const doc = { ...rectDoc(), settings: { ...rectDoc().settings, chamferDist1: 10, chamferDist2: 20 } };
    const { first, second, doc: after } = run('CHAMFER', doc, BOTTOM, RIGHT);
    expect(first.nextState?.prompt).toBe('CHAMFER (D1=10, D2=20) Select second edge of the same polyline:');
    expect(second.logs).toEqual(['CHAMFER: Applied distances (10, 20).']);
    const v = rect(after).vertices;
    expect(v).toHaveLength(5);
    expect(near(v[1].x, 140) && near(v[1].y, 0)).toBe(true);
    expect(near(v[2].x, 150) && near(v[2].y, 20)).toBe(true);
    expect(second.nextState?.name).toBe('CHAMFER');
    expect(second.nextState?.prompt).toBe('CHAMFER (D1=10, D2=20) Select first line or [Distance]:');
    const tooLarge = run('CHAMFER', { ...doc, settings: { ...doc.settings, chamferDist1: 200 } }, BOTTOM, RIGHT);
    expect(tooLarge.second.logs).toEqual(['CHAMFER: Distance (200, 20) exceeds segment length.']);
  });
});

describe('bank-f-049 #2: the Polyline option keeps FILLET running', () => {
  function polyline(doc: CadDocument, pick: Point2D): CommandActionResult {
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const poly = handleCommandInput(start, 'P', doc, null, 0.1).nextState!;
    return handleCommandPoint(poly, pick, doc, 0.5);
  }

  it('waits for the next pick after rounding a whole polyline (before: the tool ended)', () => {
    const res = polyline(withRadius(rectDoc(), 10), BOTTOM);
    expect(res.pushUndo).toBe(true);
    expect(rect(res.docPatch!(rectDoc())).vertices).toHaveLength(8);
    expect(res.nextState?.name).toBe('FILLET');
    expect(res.nextState?.step).toBe(0);
    expect(res.nextState?.mode).toBeUndefined();
    expect(res.nextState?.prompt).toBe('FILLET (R=10) Select first line, arc, or circle [Radius/Polyline/R=0]:');
  });

  it('keeps the tool after a refusal too, and R=0 still makes rounded corners sharp', () => {
    const refused = polyline(withRadius(rectDoc(), 0), BOTTOM);
    expect(refused.logs).toEqual(['FILLET (Polyline): No rounded corners to make sharp — polyline unchanged.']);
    expect(refused.nextState?.name).toBe('FILLET');
    const rounded = polyline(withRadius(rectDoc(), 10), BOTTOM).docPatch!(rectDoc());
    const sharp = polyline(withRadius(rounded, 0), BOTTOM);
    expect(sharp.logs).toEqual(['FILLET (Polyline): Made 4 rounded corner(s) sharp.']);
    expect(sharp.nextState?.name).toBe('FILLET');
  });
});

describe('bank-f-049 #3: refusals and removed constraints are shown on the canvas instruction', () => {
  it('puts a refusal on the next step as a notice and clears it with the next pick', () => {
    const tooLarge = run('FILLET', withRadius(rectDoc(), 120), BOTTOM, RIGHT);
    expect(tooLarge.second.nextState?.notice).toBe('FILLET: Cannot apply radius 120 — it is too large for these edges.');
    const next = handleCommandPoint(tooLarge.second.nextState!, BOTTOM, tooLarge.doc, 0.5);
    expect(next.nextState?.notice).toBeUndefined();
  });

  it('shows the removed-constraint note, but not a plain success', () => {
    const doc = createBlankDocument();
    doc.settings.filletRadius = 25;
    doc.entities = [
      { ...makeBaseProps(doc), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 600, y: 150 } },
      { ...makeBaseProps(doc), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 120 } },
    ];
    const plain = run('FILLET', doc, { x: 535, y: 150 }, { x: 630, y: 60 });
    expect(plain.second.nextState?.notice).toBeUndefined();
    const withRule = { ...doc, constraints: [{ id: 'len', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['h'], targetValue: 100 }] };
    const removed = run('FILLET', withRule, { x: 535, y: 150 }, { x: 630, y: 60 });
    expect(removed.second.nextState?.notice).toMatch(/^FILLET: Applied radius 25 \(removed 1 invalidated constraint\(s\)\)\./);
  });

  it('does the same for CHAMFER (same code)', () => {
    const doc = { ...rectDoc(), settings: { ...rectDoc().settings, chamferDist1: 200, chamferDist2: 200 } };
    expect(run('CHAMFER', doc, BOTTOM, RIGHT).second.nextState?.notice).toBe('CHAMFER: Distance (200, 200) exceeds segment length.');
  });
});

describe('bank-f-049 texts in all 13 languages', () => {
  const lines = [
    'FILLET: Pick a straight edge of the polyline.',
    'FILLET: Pick a second edge of the same polyline.',
    'FILLET: Pick an edge that meets the first one at a corner.',
    'FILLET: First pick cleared. Press Esc again to leave FILLET.',
    'FILLET: Cannot apply radius 120 — it is too large for these edges.',
    'CHAMFER: Pick a straight edge of the polyline.',
    'CHAMFER: Pick a second edge of the same polyline.',
    'CHAMFER: Pick an edge that meets the first one at a corner.',
    'CHAMFER: The corner is already sharp — nothing changed.',
    'CHAMFER: First pick cleared. Press Esc again to leave CHAMFER.',
  ];
  const prompts = [
    'FILLET (R=10) Select second edge of the same polyline:',
    'CHAMFER (D1=10, D2=20) Select second edge of the same polyline:',
  ];
  it.each(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en'))('%s translates every new line and prompt', async (lang) => {
    await loadAppLanguage(lang);
    expect(UI_TRANSLATIONS[lang]).toBeTruthy();
    for (const line of lines) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, `${lang}: ${line}`).not.toBe(line);
      expect(shown).toMatch(/^(FILLET|CHAMFER)/);
    }
    expect(commandHistoryLine(lines[4], lang)).toContain('120');
    for (const prompt of prompts) {
      const shown = catalogPrompt(prompt, lang);
      expect(shown, `${lang}: ${prompt}`).toBeTruthy();
      expect(shown).not.toBe(prompt);
    }
    expect(catalogPrompt(prompts[1], lang)).toContain('D1=10, D2=20');
  });
});
