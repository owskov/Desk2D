// A new nest of parts that are already nested in the drawing (kasse-skaereliste-nest-01, User Test r2 bug 5).
// Applying twice used to leave both nests, so "Sheets only" held every part twice and a laser cut it twice.
// - An earlier nest whose parts are all in the new one, and whose sheets are as NEST left them, is replaced.
// - An earlier nest that was changed by hand (parts moved, turned, deleted, or something drawn on its sheets), or
//   that holds only some of the new parts, is kept unless the user chooses to replace it (a warning says so first).
// - Nests of other parts always stay.
// Replacing removes only what that nest made (packed parts, sheet frames and labels, kerf toolpaths made from them),
// with the same code as "Nest again" from CNC / CAM Studio. Nothing the user drew is removed.

import { entityBBox, type CadDocument, type CadEntity } from '@core/index';
import { camGeometrySignature } from './camOps';
import { withoutNestRun } from './nestAgain';

export interface PriorNest {
  run: string;
  /** Sheets of the nest. */
  sheets: number;
  /** Packed parts (placements) of the nest. */
  parts: number;
}

export interface PriorNestPlan {
  /** All of their parts are in the new nest and their sheets are untouched: Apply replaces them. */
  replace: PriorNest[];
  /** Changed by hand, or only some of their parts are in the new nest: kept unless the user chooses to replace them. */
  ask: PriorNest[];
  /** Nests of other parts: always kept. */
  keep: PriorNest[];
}

const isRunMember = (e: CadEntity) => Boolean(e.nestCopy) && !e.camKerf;

/**
 * Stamps the entities of a new run with what Apply made: a geometry signature per object and the number of objects,
 * so a later Apply can see whether anything was moved, turned, edited or deleted since.
 */
export function stampNestRun<T extends CadEntity>(entities: readonly T[], run: string): T[] {
  const members = entities.filter((e) => isRunMember(e) && e.nestCopy!.run === run).length;
  return entities.map((e) =>
    isRunMember(e) && e.nestCopy!.run === run
      ? { ...e, nestCopy: { ...e.nestCopy!, fp: camGeometrySignature(e), members } }
      : e,
  );
}

interface RunInfo {
  run: string;
  entities: CadEntity[];
  sources: Set<string>;
  places: Set<string>;
  sheetNumbers: Set<number>;
  boxes: { minX: number; minY: number; maxX: number; maxY: number }[];
}

function runsOf(doc: Pick<CadDocument, 'entities'>): Map<string, RunInfo> {
  const runs = new Map<string, RunInfo>();
  for (const e of doc.entities) {
    if (!isRunMember(e)) continue;
    const tag = e.nestCopy!;
    let r = runs.get(tag.run);
    if (!r) {
      r = { run: tag.run, entities: [], sources: new Set(), places: new Set(), sheetNumbers: new Set(), boxes: [] };
      runs.set(tag.run, r);
    }
    r.entities.push(e);
    if (typeof tag.sheet === 'number') r.sheetNumbers.add(tag.sheet);
    if (tag.role === 'part') {
      r.places.add(String(tag.place ?? e.id));
      for (const id of tag.sourceIds ?? []) r.sources.add(id);
      const b = tag.sheetBox;
      if (b && !r.boxes.some((x) => x.minX === b.x && x.minY === b.y)) r.boxes.push({ minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h });
    }
  }
  return runs;
}

const summary = (r: RunInfo): PriorNest => ({ run: r.run, sheets: Math.max(1, r.sheetNumbers.size), parts: r.places.size });

/** True when the run's objects are all there, unchanged, and nothing else was drawn on its sheets. */
function untouched(doc: CadDocument, r: RunInfo): boolean {
  const members = r.entities[0]?.nestCopy?.members;
  // A nest applied before the stamp existed cannot be checked: it counts as changed (the user is asked).
  if (typeof members !== 'number' || members !== r.entities.length) return false;
  if (r.entities.some((e) => e.nestCopy!.fp !== camGeometrySignature(e))) return false;
  const boxes = r.boxes.length > 0 ? r.boxes : [];
  if (boxes.length === 0) {
    // No sheet boxes recorded (frames only): use the sheet frames themselves.
    for (const e of r.entities) {
      if (e.nestCopy!.role !== 'sheet' || e.type === 'text') continue;
      const b = entityBBox(e, doc);
      if (Number.isFinite(b.minX)) boxes.push(b);
    }
  }
  const own = new Set(r.entities.map((e) => e.id));
  for (const e of doc.entities) {
    // The nested originals may lie under a sheet (a sheet placed at the origin): they are not drawn on it.
    if (own.has(e.id) || e.nestCopy || r.sources.has(e.id)) continue;
    // Kerf toolpaths made from this nest go with it; anything else on its sheets is the user's own drawing.
    if (e.camKerf && [e.camKerf.sourceId, ...(e.camKerf.sourceIds ?? [])].some((id) => own.has(id))) continue;
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX)) continue;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    if (boxes.some((s) => cx >= s.minX && cx <= s.maxX && cy >= s.minY && cy <= s.maxY)) return false;
  }
  return true;
}

/** What a new nest of `newSourceIds` does with the nests already in the drawing (`exceptRun`: replaced anyway). */
export function planPriorNests(doc: CadDocument, newSourceIds: ReadonlySet<string>, exceptRun?: string): PriorNestPlan {
  const plan: PriorNestPlan = { replace: [], ask: [], keep: [] };
  if (newSourceIds.size === 0) return plan;
  for (const r of runsOf(doc).values()) {
    if (r.run === exceptRun) continue;
    const overlap = [...r.sources].some((id) => newSourceIds.has(id));
    if (!overlap) plan.keep.push(summary(r));
    else if ([...r.sources].every((id) => newSourceIds.has(id)) && untouched(doc, r)) plan.replace.push(summary(r));
    else plan.ask.push(summary(r));
  }
  return plan;
}

/** The drawing without these nests (their packed parts, sheet frames, labels and kerf toolpaths). */
export function withoutNestRuns(doc: CadDocument, runs: readonly string[]): CadDocument {
  return runs.reduce((d, run) => withoutNestRun(d, run), doc);
}

/** The nests in the drawing, each with its sheets and packed parts (for the message after Apply). */
export function nestRunsInDrawing(doc: Pick<CadDocument, 'entities'>): PriorNest[] {
  return [...runsOf(doc).values()].map(summary);
}

/** The source objects a new nest packs (from its packed copies). */
export function nestSourceIdsOf(entities: readonly CadEntity[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entities) if (e.nestCopy?.role === 'part') for (const id of e.nestCopy.sourceIds ?? []) ids.add(id);
  return ids;
}
