// A new nest of parts that are already nested in the drawing (kasse-skaereliste-nest-01, User Test r2 bug 5).
// Applying twice used to leave both nests, so "Sheets only" held every part twice and a laser cut it twice.
// - An earlier nest whose parts are all in the new one, and whose sheets are as NEST left them, is replaced.
// - An earlier nest that was changed by hand (parts moved, turned, deleted, or something drawn on its sheets), or
//   that holds only some of the new parts, is kept unless the user chooses to replace it (a warning says so first).
// - Nests of other parts always stay.
// Replacing removes only what that nest made for these parts (their packed copies, kerf toolpaths made from them, and
// the frames and labels of sheets left without parts), with the same code as "Nest again" from CNC / CAM Studio.
// Sheets of the earlier nest that still hold other parts stay (User Test r3: nesting only the second of two boxes
// must not take away the first box's sheet). Nothing the user drew is removed.

import { entityBBox, type CadDocument, type CadEntity } from '@core/index';
import { camGeometrySignature } from './camOps';
import { withoutSourcesAndKerf } from './kerfSources';

export interface PriorNest {
  run: string;
  /** Sheets of the nest. */
  sheets: number;
  /** Packed parts (placements) of the nest. */
  parts: number;
  /** Sheets that replacing it for the new parts removes (all their parts are in the new nest). */
  goneSheets: number;
  /** Sheets that stay when it is replaced, because they still hold other parts. */
  keptSheets: number;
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
  sheetNumbers: Set<string>;
  /** Per sheet: the sources of the parts on it. */
  sheetSources: Map<string, Set<string>[]>;
  boxes: { minX: number; minY: number; maxX: number; maxY: number }[];
  /** The remnant outline and cut-outs this run was nested on (core-pladerest): stock that was there before it. */
  remnantIds: Set<string>;
  /** Sheets of this run whose frame a later remnant nest uses as its remnant: they hold that nest's parts too. */
  stockSheets: Set<string>;
}

function runsOf(doc: Pick<CadDocument, 'entities'>): Map<string, RunInfo> {
  const runs = new Map<string, RunInfo>();
  for (const e of doc.entities) {
    if (!isRunMember(e)) continue;
    const tag = e.nestCopy!;
    let r = runs.get(tag.run);
    if (!r) {
      r = { run: tag.run, entities: [], sources: new Set(), places: new Set(), sheetNumbers: new Set(), sheetSources: new Map(), boxes: [], remnantIds: new Set(), stockSheets: new Set() };
      runs.set(tag.run, r);
    }
    r.entities.push(e);
    for (const id of tag.remnantIds ?? []) r.remnantIds.add(id);
    const key = sheetKey(tag);
    if (key !== null) r.sheetNumbers.add(key);
    if (tag.role === 'part') {
      r.places.add(String(tag.place ?? e.id));
      for (const id of tag.sourceIds ?? []) r.sources.add(id);
      if (key !== null) {
        const list = r.sheetSources.get(key) ?? [];
        list.push(new Set(tag.sourceIds ?? []));
        r.sheetSources.set(key, list);
      }
      const b = tag.sheetBox;
      if (b && !r.boxes.some((x) => x.minX === b.x && x.minY === b.y)) r.boxes.push({ minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h });
    }
  }
  // A sheet frame of one nest that another nest used as its remnant is that nest's stock now (core-pladerest).
  for (const r of runs.values()) {
    for (const e of r.entities) {
      const key = sheetKey(e.nestCopy!);
      if (key === null || e.nestCopy!.role === 'part') continue;
      for (const other of runs.values()) if (other !== r && other.remnantIds.has(e.id)) r.stockSheets.add(key);
    }
  }
  return runs;
}

/** A sheet of a run: its number, per material when the run nested each material on its own sheets. */
function sheetKey(tag: NonNullable<CadEntity['nestCopy']>): string | null {
  return typeof tag.sheet === 'number' ? `${tag.material ?? ''}\u0000${tag.sheet}` : null;
}

const overlaps = (ids: Iterable<string>, newSources: ReadonlySet<string>) => [...ids].some((id) => newSources.has(id));

function summary(r: RunInfo, newSources?: ReadonlySet<string>): PriorNest {
  const sheets = Math.max(1, r.sheetNumbers.size);
  if (!newSources) return { run: r.run, sheets, parts: r.places.size, goneSheets: 0, keptSheets: sheets };
  const gone = goneSheetKeys(r, newSources).size;
  return { run: r.run, sheets, parts: r.places.size, goneSheets: gone, keptSheets: sheets - gone };
}

/** The sheets of a run that replacing it for `newSources` removes: all their parts go, and no later nest stands on them. */
function goneSheetKeys(r: RunInfo, newSources: ReadonlySet<string>): Set<string> {
  const allGone = [...r.sources].every((id) => newSources.has(id));
  const keys = allGone ? [...r.sheetNumbers] : [...r.sheetSources].filter(([, list]) => list.every((src) => overlaps(src, newSources))).map(([k]) => k);
  // A run without sheet numbers counts as one sheet, as in summary().
  if (allGone && r.sheetNumbers.size === 0) return new Set(['']);
  return new Set(keys.filter((k) => !r.stockSheets.has(k)));
}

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
    // The remnant the run was nested on (with its cut-outs) was there first: it is the sheet, not a change by hand.
    if (own.has(e.id) || e.nestCopy || r.sources.has(e.id) || r.remnantIds.has(e.id)) continue;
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
    const overlap = overlaps(r.sources, newSourceIds);
    if (!overlap) plan.keep.push(summary(r));
    else if ([...r.sources].every((id) => newSourceIds.has(id)) && untouched(doc, r)) plan.replace.push(summary(r, newSourceIds));
    else plan.ask.push(summary(r, newSourceIds));
  }
  return plan;
}

/**
 * The drawing without what these nests made for the parts in `newSourceIds`: their packed copies (with markings), kerf
 * toolpaths made from them, and the frames and labels of sheets left without parts. Sheets that still hold other parts
 * stay, and the run's remaining objects are stamped with their new count, so they still count as untouched.
 */
export function withoutPriorNests(doc: CadDocument, runs: readonly string[], newSourceIds: ReadonlySet<string>): CadDocument {
  if (runs.length === 0) return doc;
  const wanted = new Set(runs);
  const gone = new Set<string>();
  const remaining = new Map<string, CadEntity[]>();
  for (const r of runsOf(doc).values()) {
    if (!wanted.has(r.run)) continue;
    const goneSheets = goneSheetKeys(r, newSourceIds);
    const allGone = [...r.sources].every((id) => newSourceIds.has(id)) && r.stockSheets.size === 0;
    const rest: CadEntity[] = [];
    for (const e of r.entities) {
      const tag = e.nestCopy!;
      const key = sheetKey(tag);
      const drop = allGone
        || (tag.role === 'part' ? overlaps(tag.sourceIds ?? [], newSourceIds) : key !== null && goneSheets.has(key));
      if (drop) gone.add(e.id);
      else rest.push(e);
    }
    if (rest.length > 0 && rest.length < r.entities.length) remaining.set(r.run, rest);
  }
  if (gone.size === 0) return doc;
  const restamp = new Map<string, number>();
  for (const [, rest] of remaining) for (const e of rest) restamp.set(e.id, rest.length);
  const entities = withoutSourcesAndKerf(doc.entities, gone).map((e) => {
    const n = restamp.get(e.id);
    return n !== undefined && typeof e.nestCopy?.members === 'number' ? { ...e, nestCopy: { ...e.nestCopy, members: n } } : e;
  });
  return { ...doc, entities };
}

/** The nests in the drawing, each with its sheets and packed parts (for the message after Apply). */
export function nestRunsInDrawing(doc: Pick<CadDocument, 'entities'>): PriorNest[] {
  return [...runsOf(doc).values()].map((r) => summary(r));
}

/** The source objects a new nest packs (from its packed copies). */
export function nestSourceIdsOf(entities: readonly CadEntity[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entities) if (e.nestCopy?.role === 'part') for (const id of e.nestCopy.sourceIds ?? []) ids.add(id);
  return ids;
}

/**
 * The drawing as Apply leaves it before the new parts go in: the earlier nests of `newSourceIds` that Apply replaces
 * are gone. Nesting on a remnant reads the remnant from this drawing, so the earlier copies of the same parts on it are
 * not cut-outs to keep free (core-pladerest-03). `runs` are the nests taken away; Apply replaces them as well.
 */
export function withoutReplacedNests(
  doc: CadDocument,
  newSourceIds: ReadonlySet<string>,
  opts: { exceptRun?: string; replaceAsked?: boolean } = {},
): { doc: CadDocument; runs: string[] } {
  const plan = planPriorNests(doc, newSourceIds, opts.exceptRun);
  const runs = [...plan.replace, ...(opts.replaceAsked ? plan.ask : [])].map((r) => r.run);
  return runs.length === 0 ? { doc, runs } : { doc: withoutPriorNests(doc, runs, newSourceIds), runs };
}
