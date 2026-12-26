// Nesting on a remnant (core-pladerest) together with replacing an earlier nest of the same parts (kasse-skaereliste).
// - A box nested on a remnant and nested again on it: the earlier nest is replaced with a message and one Undo, the
//   earlier copies of the box are not cut-outs of the remnant, and the remnant stays a remnant (never a part).
// - A remnant that an earlier nest used, used again for other parts: the earlier nest stays and is kept free.
// - The sheet of an earlier nest used as the remnant of a later one: replacing the earlier nest keeps that sheet.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from '../laser/fingerBox';
import { laserDrawingScope } from '../laser/laserNestScope';
import { cleanDocumentForLaser, getDefaultLaserProfile, parseDxfForLaser, writeLaserDxf } from '../laser/laserCleanup';
import { extractNestableParts, nestParts2D } from './nestingEngine';
import { findRemnantSuspects, nestRemnantStockIds } from './nestPrep';
import { resolveNestRemnant } from './nestRemnant';
import { nestSourceIdsOf, planPriorNests, stampNestRun, withoutPriorNests, withoutReplacedNests } from './nestReplace';

function withBox(doc: CadDocument, at: { x: number; y: number }, mm: number): string[] {
  const p = { ...defaultFingerBoxParams('mm'), width: mm, depth: mm * 0.6, height: mm * 0.4, thickness: 6, kerf: 0.15, fingerWidth: 12 };
  const box = buildFingerBox(p, 'mm');
  expect(box.ok).toBe(true);
  const ents = fingerBoxEntities(box, doc, at);
  doc.entities.push(...ents);
  return ents.map((e) => e.id);
}

function plate(doc: CadDocument, x: number, y: number, w: number, h: number): CadEntity {
  const e: CadEntity = {
    ...makeBaseProps(doc), id: createId(), layer: '0', type: 'polyline', closed: true,
    vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  };
  doc.entities.push(e);
  return e;
}

const GAP = { spacing: 4, sheetMargin: 4 };
const partsOf = (doc: CadDocument, run?: string) =>
  doc.entities.filter((e) => e.nestCopy?.role === 'part' && !e.camKerf && (!run || e.nestCopy.run === run));
const placesOf = (doc: CadDocument, run?: string) => new Set(partsOf(doc, run).map((e) => `${e.nestCopy!.run}:${e.nestCopy!.place}`)).size;
const runOf = (ents: readonly CadEntity[]) => ents.find((e) => e.nestCopy)!.nestCopy!.run;

/** Nest `ids` as Nesting Studio does; `remnantId` nests them on that outline, read from the drawing after Apply. */
function nest(doc: CadDocument, ids: string[], remnantId?: string, replaceAsked = false) {
  const selected = new Set(ids);
  const after = withoutReplacedNests(doc, selected, { replaceAsked });
  const remnant = remnantId ? resolveNestRemnant(after.doc, remnantId) : null;
  if (remnant && !remnant.ok) throw new Error(`remnant: ${remnant.problem}`);
  const res = nestParts2D(doc, ids, {
    ...(remnant?.ok ? { sheetWidth: 0, sheetHeight: 0, sheetContour: remnant.contour } : { sheetWidth: 1200, sheetHeight: 900 }),
    ...GAP,
    quality: 'fast',
    timeBudgetMs: 3000,
    allowedRotationsDeg: [0, 90, 180, 270],
  });
  const run = runOf(res.addedEntities);
  const sources = nestSourceIdsOf(res.addedEntities);
  const plan = planPriorNests(doc, sources);
  const gone = [...new Set([...plan.replace, ...(replaceAsked ? plan.ask : [])].map((r) => r.run).concat(after.runs))];
  const base = withoutPriorNests(doc, gone, new Set([...sources, ...selected]));
  const next: CadDocument = { ...base, entities: [...base.entities, ...stampNestRun(res.addedEntities, run)] };
  const selection = new Set(res.placements.flatMap((p) => p.placedEntityIds));
  return { doc: next, plan, run, selection, placed: res.placedCount, remnant: remnant?.ok ? remnant : null };
}

const boxOf = (doc: CadDocument, ents: CadEntity[]) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of ents) for (const v of e.type === 'polyline' ? e.vertices : []) {
    minX = Math.min(minX, v.x); minY = Math.min(minY, v.y); maxX = Math.max(maxX, v.x); maxY = Math.max(maxY, v.y);
  }
  return { minX, minY, maxX, maxY };
};
const inside = (doc: CadDocument, ents: CadEntity[], p: CadEntity) => {
  const a = boxOf(doc, ents);
  const b = boxOf(doc, [p]);
  return a.minX >= b.minX - 1e-6 && a.maxX <= b.maxX + 1e-6 && a.minY >= b.minY - 1e-6 && a.maxY <= b.maxY + 1e-6;
};

describe('a box nested on a remnant and nested again', () => {
  it('replaces the earlier nest on the remnant, keeps the remnant, and does not keep the earlier copies free', () => {
    const doc = createBlankDocument('kasse-rest', 'mm');
    const box = withBox(doc, { x: 0, y: 0 }, 240);
    const rest = plate(doc, 0, -1400, 820, 520);
    const first = nest(doc, box, rest.id);
    expect(first.placed).toBe(6);
    expect(first.remnant!.holeCount).toBe(0);

    // The remnant is stock now: it starts as a remnant, never as a part.
    expect([...nestRemnantStockIds(first.doc)]).toContain(rest.id);
    const parts = extractNestableParts(first.doc, [...box, rest.id], { groupHoles: true, attachMarkings: true }).parts;
    expect(findRemnantSuspects(first.doc, parts).find((s) => s.remnantEntityId === rest.id)).toMatchObject({ kind: 'remnant', remnantEarlier: true });

    const second = nest(first.doc, box, rest.id);
    // The remnant under the earlier nest is no change by hand: the earlier nest is replaced without asking.
    expect(second.plan.replace.map((r) => r.run)).toEqual([first.run]);
    expect(second.plan.ask).toEqual([]);
    // The earlier copies of the same box go on Apply, so they are not cut-outs of the remnant.
    expect(second.remnant!.holeCount).toBe(0);
    expect(second.placed).toBe(6);
    expect(placesOf(second.doc)).toBe(6);
    expect(partsOf(second.doc, first.run)).toEqual([]);
    expect(second.doc.entities.some((e) => e.id === rest.id)).toBe(true);
    expect(inside(second.doc, partsOf(second.doc, second.run), rest)).toBe(true);
    expect([...nestRemnantStockIds(second.doc)]).toContain(rest.id);

    // Laser Clean immediately after the second transfer: only the six current copies reach the cutting file.
    const scope = laserDrawingScope(second.doc, second.selection);
    expect(scope).toEqual(partsOf(second.doc, second.run).map((e) => e.id));
    expect(laserDrawingScope(second.doc, new Set())).toEqual(scope);
    const profile = getDefaultLaserProfile();
    const clean = cleanDocumentForLaser(second.doc, profile, { scopeIds: new Set(scope) });
    const file = writeLaserDxf(clean, profile.output, 'box');
    const cuts = parseDxfForLaser(file.text, 'box.dxf').doc.entities;
    expect(cuts).toHaveLength(6);
    expect(cuts.every((e) => e.layer === 'CUT' && e.type === 'polyline' && e.closed)).toBe(true);
  });
});

describe('a remnant that an earlier nest used, used again', () => {
  it('for other parts: the earlier nest stays and is kept free; then the first box again replaces only its own nest', () => {
    const doc = createBlankDocument('to-kasser-rest', 'mm');
    const box1 = withBox(doc, { x: 0, y: 0 }, 240);
    const box2 = withBox(doc, { x: 0, y: -700 }, 120);
    const rest = plate(doc, 0, -2000, 1000, 620);
    const first = nest(doc, box1, rest.id);
    expect(first.placed).toBe(6);

    const second = nest(first.doc, box2, rest.id);
    expect(second.plan.replace).toEqual([]);
    expect(second.plan.ask).toEqual([]);
    expect(second.plan.keep.map((r) => r.run)).toEqual([first.run]);
    // The first box's copies lie on the remnant: they are cut-outs the second nest keeps free.
    expect(second.remnant!.holeCount).toBeGreaterThanOrEqual(6);
    expect(second.placed).toBe(6);
    expect(placesOf(second.doc, first.run)).toBe(6);
    expect(placesOf(second.doc, second.run)).toBe(6);

    const third = nest(second.doc, box1, rest.id);
    expect(third.plan.replace.map((r) => r.run)).toEqual([first.run]);
    expect(third.plan.ask).toEqual([]);
    // Only the second box's copies are cut-outs now.
    const firstCopies = new Set(partsOf(second.doc, first.run).map((e) => e.id));
    const secondCopies = new Set(partsOf(second.doc, second.run).map((e) => e.id));
    expect(third.remnant!.sourceEntityIds.some((id) => firstCopies.has(id))).toBe(false);
    expect(third.remnant!.sourceEntityIds.filter((id) => secondCopies.has(id)).length).toBeGreaterThanOrEqual(6);
    expect(placesOf(third.doc, first.run)).toBe(0);
    expect(placesOf(third.doc, second.run)).toBe(6);
    expect(placesOf(third.doc, third.run)).toBe(6);
  });

  it('the sheet of an earlier nest used as a remnant: replacing the earlier nest keeps that sheet', () => {
    const doc = createBlankDocument('ark-som-rest', 'mm');
    const box1 = withBox(doc, { x: 0, y: 0 }, 240);
    const box2 = withBox(doc, { x: 0, y: -700 }, 120);
    const first = nest(doc, box1);
    expect(first.placed).toBe(6);
    const frame = first.doc.entities.find((e) => e.nestCopy?.run === first.run && e.nestCopy.role === 'sheet' && e.type === 'polyline');
    expect(frame).toBeDefined();

    const second = nest(first.doc, box2, frame!.id);
    expect(second.placed).toBe(6);
    expect(second.plan.keep.map((r) => r.run)).toEqual([first.run]);

    const third = nest(second.doc, box1);
    expect(third.plan.replace.map((r) => r.run)).toEqual([first.run]);
    // The sheet holds the second box now: it stays, and the message counts it as a sheet that stays.
    expect(third.plan.replace[0]).toMatchObject({ goneSheets: 0, keptSheets: 1 });
    expect(third.doc.entities.some((e) => e.id === frame!.id)).toBe(true);
    expect(placesOf(third.doc, first.run)).toBe(0);
    expect(placesOf(third.doc, second.run)).toBe(6);
    expect(inside(third.doc, partsOf(third.doc, second.run), frame!)).toBe(true);
  });
});
