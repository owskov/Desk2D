/**
 * Rules on a single part: the right edge, the right point and a clear reference (bindinger-valg-01).
 *
 * Found by blind users on a plate with a hole and on a bracket with an end arc and a hole: a click on the centre of
 * the hole was refused by Horizontal / Vertical distance, so the hole could only be placed from its rim. Every check
 * measures the geometry after the change, in millimetres and in inches.
 */
import { describe, expect, it } from 'vitest';
import type { Point2D } from '../geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type CadUnit } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { updateRuleKeepingCorners } from './sketchDimension';

interface Run {
  doc: CadDocument;
  logs: string[];
  prompts: string[];
  state: ActiveCommandState | null;
  undoSteps: number;
}

/** Start `cmd` with `selected`, click `clicks`, then type `values`. Applied the way the app applies it. */
/** Pick distance: about 1 mm on screen at a normal zoom, in the drawing's own unit. */
const pickTol = (doc: CadDocument) => (doc.settings.units === 'in' ? 1 / 25.4 : 1);

function run(doc: CadDocument, cmd: string, selected: string[], clicks: Point2D[], values: string[] = []): Run {
  const logs: string[] = [];
  const prompts: string[] = [];
  let undoSteps = 0;
  let out = doc;
  const started = startCommand(cmd, doc, new Set(selected));
  logs.push(...(started.logs ?? []));
  if (started.docPatch) {
    out = started.docPatch(out);
    if (started.pushUndo) undoSteps++;
  }
  let state = started.nextState ?? null;
  if (state) prompts.push(state.prompt);
  const take = (r: ReturnType<typeof handleCommandPoint>) => {
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      out = r.docPatch(out);
      if (r.pushUndo) undoSteps++;
    }
    state = r.nextState ?? null;
    if (state) prompts.push(state.prompt);
  };
  for (const pt of clicks) if (state) take(handleCommandPoint(state, pt, out, pickTol(out)));
  for (const v of values) if (state) take(handleCommandInput(state, v, out, null, 1));
  return { doc: out, logs, prompts, state, undoSteps };
}

const r6 = (n: number) => Number(n.toFixed(6)) + 0;
const ent = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as CadEntity;
const centre = (doc: CadDocument, id: string) => {
  const e = ent(doc, id);
  if (e.type !== 'circle' && e.type !== 'arc') throw new Error(`${id} is not round`);
  return [r6(e.center.x), r6(e.center.y)];
};
const corners = (doc: CadDocument, id: string) => {
  const e = ent(doc, id);
  if (e.type !== 'polyline') throw new Error(`${id} is not a polyline`);
  return e.vertices.map((v) => [r6(v.x), r6(v.y)]);
};

/** A plate W × H drawn with RECTANG and a Ø hole drawn with CIRCLE, the way a user draws them. */
function plateWithHole(units: CadUnit, w: number, h: number, hx: number, hy: number, r: number) {
  let doc = createBlankDocument('Plate', units);
  doc = run(doc, 'RECTANG', [], [{ x: 0, y: 0 }, { x: w, y: h }]).doc;
  doc = run(doc, 'CIRCLE', [], [{ x: hx, y: hy }, { x: hx + r, y: hy }]).doc;
  const [plate, hole] = doc.entities.map((e) => e.id);
  return { doc, plate, hole };
}

const UNITS: Array<{ units: CadUnit; k: number }> = [
  { units: 'mm', k: 1 },
  { units: 'in', k: 1 / 25.4 },
];

describe.each(UNITS)('Horizontal / Vertical distance to the centre of a hole ($units)', ({ units, k }) => {
  const s = (n: number) => r6(n * k);
  const fmt = (n: number) => (n * k).toFixed(createBlankDocument('x', units).settings.precision);

  it('K4: a selected plate suggests its height, never 0.00 (already right on udvikling, kept)', () => {
    const { doc, plate } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCVERT', [plate], [], [String(s(80))]);
    expect(r.prompts[0]).toContain(`<${fmt(60)}>`);
    expect(r.prompts.join('\n')).not.toMatch(/<0\.0+>/);
    expect(corners(r.doc, plate)).toEqual([[0, 0], [s(120), 0], [s(120), s(80)], [0, s(80)]]);
    expect(r.undoSteps).toBe(1);
  });

  it('K4: the left edge, then a click on the centre of the hole → the hole is placed from its centre', () => {
    const { doc, plate, hole } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(35))]);
    expect(r.prompts.at(-1)).toContain(`<${fmt(20)}>`);
    expect(r.logs.join('\n')).not.toMatch(/inside a circle/);
    expect(centre(r.doc, hole)).toEqual([s(35), s(30)]);
    expect(corners(r.doc, plate)).toEqual(corners(doc, plate));
    expect(r.undoSteps).toBe(1);
    const c = (r.doc.constraints ?? []).find((x) => x.kind === 'horizontalDist')!;
    expect(c.entityIds).toEqual([plate, hole]);
    expect(c.pointIndices?.[1]).toBe(2);
  });

  it('K4: the centre first, then the edge, works the same', () => {
    const { doc, plate, hole } = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    const r = run(doc, 'DCVERT', [], [{ x: s(20), y: s(30) }, { x: s(60), y: 0 }], [String(s(15))]);
    expect(r.prompts[1]).toMatch(/second object/);
    expect(centre(r.doc, hole)).toEqual([s(20), s(15)]);
    expect(corners(r.doc, plate)).toEqual(corners(doc, plate));
    expect(r.undoSteps).toBe(1);
  });

  it('K4: a smaller or larger value never puts the hole on the other side of the edge', () => {
    const base = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    // From the left edge: 4 stays right of it, not at −4.
    let r = run(base.doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(4))]);
    expect(centre(r.doc, base.hole)).toEqual([s(4), s(30)]);
    // From the right edge: 90 stays left of it (x = 30), not right of it (x = 210).
    r = run(base.doc, 'DCHORIZ', [], [{ x: s(120), y: s(30) }, { x: s(20), y: s(30) }], [String(s(90))]);
    expect(centre(r.doc, base.hole)).toEqual([s(30), s(30)]);
    // From the top edge: 45 stays below it (y = 15).
    r = run(base.doc, 'DCVERT', [], [{ x: s(60), y: s(60) }, { x: s(20), y: s(30) }], [String(s(45))]);
    expect(centre(r.doc, base.hole)).toEqual([s(20), s(15)]);
  });

  it('K4: a longer plate keeps the hole at its distance from the left edge', () => {
    const base = plateWithHole(units, s(120), s(60), s(20), s(30), s(5));
    let doc = run(base.doc, 'AUTOCONSTRAINT', [base.plate], []).doc;
    doc = run(doc, 'DCHORIZ', [base.plate], [], [String(s(120))]).doc;
    doc = run(doc, 'DCHORIZ', [], [{ x: 0, y: s(30) }, { x: s(20), y: s(30) }], [String(s(20))]).doc;
    const width = (doc.constraints ?? []).find((c) => c.kind === 'horizontalDist' && c.entityIds.length === 1)!;
    const kept = updateRuleKeepingCorners(doc, width.id, { expression: String(s(160)), targetValue: s(160) }, 'en');
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(corners(kept.doc, base.plate)).toEqual([[0, 0], [s(160), 0], [s(160), s(60)], [0, s(60)]]);
    expect(centre(kept.doc, base.hole)).toEqual([s(20), s(30)]);
  });

  it('K8: the centre of the end arc of a bracket can be clicked too', () => {
    let doc = createBlankDocument('Bracket', units);
    const line = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
    doc = {
      ...doc,
      entities: [
        { ...line, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: s(62) } },
        { ...line, id: 'a', type: 'arc', center: { x: s(100), y: s(31) }, radius: s(31), startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      ] as CadEntity[],
    };
    const r = run(doc, 'DCHORIZ', [], [{ x: s(100), y: s(31) }, { x: 0, y: s(20) }], [String(s(90))]);
    expect(r.prompts[1]).toMatch(/second object/);
    expect(r.prompts.at(-1)).toContain(`<${fmt(100)}>`);
    expect(centre(r.doc, 'a')).toEqual([s(90), s(31)]);
    expect(r.undoSteps).toBe(1);
  });
});
