/**
 * Associative arrays (ARRAY, ARRAYPOLAR, ARRAYPATH) in DWG and DXF (dwg-moenster-advarsel-01).
 *
 * An array is kept as `DESK2D` XDATA on its own objects, so other programs see ordinary objects and nothing depends
 * on handles or entity ids:
 * - every member carries `ARRAY` + JSON `{v:1,i,a}` (its id when saved, the array id); the originals also carry `m`,
 *   the array's layout (`AssociativeArrayMeta`);
 * - the path curve of a path array carries `ARRAY_PATH` + JSON `{v:1,i}`.
 *
 * On open, an array is restored only when ARRAYEDIT's own check (`updateAssociativeArray`) finds every member exactly
 * where the stored layout puts it. When another program moved, edited, erased or copied a member, or changed the path,
 * the array opens as the loose objects in the file: nothing is ever moved or overwritten.
 */
import type { AssociativeArrayMeta, CadDocument, CadEntity } from './types';
import { jsonXdataChunks } from './wireNetExchange';
import { updateAssociativeArray } from './v4ModifyOps';

export const ARRAY_XDATA_TAG = 'ARRAY';
export const ARRAY_PATH_XDATA_TAG = 'ARRAY_PATH';

/** What an object of a DWG or DXF says about its array. */
export interface ArrayFileTag {
  /** The object's id when it was saved. */
  id: string;
  /** The array this object belongs to (members only; a path curve has none). */
  arrayId?: string;
  /** The layout, on the originals of the array. */
  meta?: AssociativeArrayMeta;
}

/** What a DWG or DXF save keeps of the arrays: the XDATA strings per entity id (tag first), and the arrays counted. */
export interface ArrayExchangePlan {
  tags: Map<string, string[]>;
  kept: number;
  lost: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The layers unlocked: a locked layer stops ARRAYEDIT from changing an array, not the array from being one. */
function unlocked(doc: CadDocument): CadDocument {
  return doc.layers.some((l) => l.locked) ? { ...doc, layers: doc.layers.map((l) => (l.locked ? { ...l, locked: false } : l)) } : doc;
}

/**
 * True when ARRAYEDIT can rebuild the array as it is: every member is exactly where the stored layout puts it. Only the
 * array, its path and the objects that share a group with it are passed, which is all ARRAYEDIT's check looks at.
 */
function rebuilds(doc: CadDocument, arrayId: string, members: readonly CadEntity[], byGroup: ReadonlyMap<string, CadEntity[]>): boolean {
  const meta = members[0]?.arrayMeta;
  if (!meta) return false;
  const own = new Set<CadEntity>(members);
  const path = meta.kind === 'path' ? doc.entities.find((e) => e.id === meta.pathEntityId) : undefined;
  if (path) own.add(path);
  for (const m of members) for (const e of (m.groupId ? byGroup.get(m.groupId) : undefined) ?? []) own.add(e);
  const entities = doc.entities.filter((e) => own.has(e));
  return !updateAssociativeArray({ ...doc, entities }, arrayId, {}).error;
}

function groupIndex(entities: readonly CadEntity[]): Map<string, CadEntity[]> {
  const byGroup = new Map<string, CadEntity[]>();
  for (const e of entities) {
    if (!e.groupId) continue;
    const list = byGroup.get(e.groupId);
    if (list) list.push(e);
    else byGroup.set(e.groupId, [e]);
  }
  return byGroup;
}

/**
 * Which arrays a DWG or DXF save keeps and the XDATA for their objects. `canTag` says whether an object is written as
 * exactly one object of the file that can carry Desk2D's XDATA. An array is kept only when all its objects and its path
 * can, it has its originals recorded, and ARRAYEDIT could rebuild it now. Arrays on sheets or in blocks are lost.
 */
export function planArrayExchange(doc: CadDocument, canTag: (e: CadEntity) => boolean): ArrayExchangePlan {
  const tags = new Map<string, string[]>();
  const all = new Set<string>();
  const model = new Map<string, CadEntity[]>();
  for (const e of doc.entities) {
    if (!e.arrayMeta) continue;
    all.add(e.arrayMeta.arrayId);
    const list = model.get(e.arrayMeta.arrayId);
    if (list) list.push(e);
    else model.set(e.arrayMeta.arrayId, [e]);
  }
  for (const list of [...(doc.layouts ?? []).map((l) => l.paperEntities ?? []), ...Object.values(doc.blocks ?? {}).map((b) => b.entities ?? [])]) {
    for (const e of list) if (e.arrayMeta) all.add(e.arrayMeta.arrayId);
  }
  if (all.size === 0) return { tags, kept: 0, lost: 0 };
  const check = unlocked(doc);
  const byGroup = groupIndex(doc.entities);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  let kept = 0;
  for (const [arrayId, members] of model) {
    const meta = members[0].arrayMeta!;
    const sources = new Set(meta.sourceIds ?? []);
    const json = JSON.stringify(meta);
    if (!sources.size || members.some((e) => JSON.stringify(e.arrayMeta) !== json) || !members.every(canTag)) continue;
    const path = meta.kind === 'path' ? byId.get(meta.pathEntityId ?? '') : undefined;
    if (meta.kind === 'path' && (!path || path.arrayMeta || !canTag(path))) continue;
    if (!rebuilds(check, arrayId, members, byGroup)) continue;
    const own = new Map<string, string[]>();
    let fits = true;
    for (const e of members) {
      const chunks = jsonXdataChunks({ v: 1, i: e.id, a: arrayId, ...(sources.has(e.id) ? { m: meta } : {}) });
      if (!chunks) fits = false;
      else own.set(e.id, [ARRAY_XDATA_TAG, ...chunks]);
    }
    if (!fits) continue;
    for (const [id, strings] of own) tags.set(id, strings);
    if (path) tags.set(path.id, [ARRAY_PATH_XDATA_TAG, ...(jsonXdataChunks({ v: 1, i: path.id }) ?? [])]);
    kept++;
  }
  return { tags, kept, lost: all.size - kept };
}

function parseMeta(raw: unknown): AssociativeArrayMeta | undefined {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || (m.kind !== 'rect' && m.kind !== 'polar' && m.kind !== 'path')) return undefined;
  if (!Array.isArray(m.sourceIds) || !m.sourceIds.length || !m.sourceIds.every((s) => typeof s === 'string')) return undefined;
  for (const k of ['rows', 'cols', 'rowSpacing', 'colSpacing', 'angle', 'count', 'fillAngleDeg', 'pathSpacing']) {
    if (m[k] !== undefined && !finite(m[k])) return undefined;
  }
  const c = m.center as { x?: unknown; y?: unknown } | undefined;
  if (m.center !== undefined && !(c && finite(c.x) && finite(c.y))) return undefined;
  if (m.kind === 'path' && typeof m.pathEntityId !== 'string') return undefined;
  return m as unknown as AssociativeArrayMeta;
}

/** The strings of an `ARRAY` or `ARRAY_PATH` XDATA (tag first). Undefined for anything else or a newer format. */
export function parseArrayXdata(strings: readonly string[]): ArrayFileTag | undefined {
  const tag = strings[0]?.trim().toUpperCase();
  if (tag !== ARRAY_XDATA_TAG && tag !== ARRAY_PATH_XDATA_TAG) return undefined;
  try {
    const data = JSON.parse(strings.slice(1).join('')) as Record<string, unknown>;
    if (data?.v !== 1 || typeof data.i !== 'string' || !data.i) return undefined;
    if (tag === ARRAY_PATH_XDATA_TAG) return { id: data.i };
    if (typeof data.a !== 'string' || !data.a) return undefined;
    const meta = data.m === undefined ? undefined : parseMeta(data.m);
    if (data.m !== undefined && !meta) return undefined;
    return { id: data.i, arrayId: data.a, ...(meta ? { meta } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * After a DXF or DWG is read: gives the arrays back to their model-space objects, when every member is still exactly
 * where the array puts it. Every other array stays the loose objects in the file. Changes `doc` in place.
 */
export function restoreArraysFromFile(doc: CadDocument, tagOf: (e: CadEntity) => ArrayFileTag | undefined): { restored: number; released: number } {
  const byOldId = new Map<string, CadEntity | null>();
  const arrays = new Map<string, { entity: CadEntity; tag: ArrayFileTag }[]>();
  for (const e of doc.entities) {
    const tag = tagOf(e);
    if (!tag) continue;
    // The same saved id twice: a member copied in another program. Neither copy can be told from the other.
    byOldId.set(tag.id, byOldId.has(tag.id) ? null : e);
    if (!tag.arrayId) continue;
    const list = arrays.get(tag.arrayId);
    if (list) list.push({ entity: e, tag });
    else arrays.set(tag.arrayId, [{ entity: e, tag }]);
  }
  if (arrays.size === 0) return { restored: 0, released: 0 };
  const check = unlocked(doc);
  const byGroup = groupIndex(doc.entities);
  let restored = 0;
  let released = 0;
  for (const [arrayId, list] of arrays) {
    const members = list.map((m) => m.entity);
    const metas = list.flatMap((m) => (m.tag.meta ? [m.tag.meta] : []));
    const meta = metas[0];
    const own = new Set(members);
    const mapped = (id: string | undefined) => (id === undefined ? undefined : byOldId.get(id) ?? undefined);
    const sourceIds = meta?.sourceIds?.map((id) => mapped(id));
    const path = meta?.kind === 'path' ? mapped(meta.pathEntityId) : undefined;
    const ok = !!meta && metas.every((m) => JSON.stringify(m) === JSON.stringify(meta)) &&
      list.every((m) => byOldId.get(m.tag.id) === m.entity) &&
      !!sourceIds?.length && sourceIds.every((s) => s && own.has(s)) && new Set(sourceIds).size === sourceIds.length &&
      (meta.kind !== 'path' || (!!path && !own.has(path) && !path.arrayMeta));
    if (ok) {
      const restoredMeta: AssociativeArrayMeta = {
        ...meta,
        arrayId,
        sourceIds: sourceIds!.map((s) => s!.id),
        ...(path ? { pathEntityId: path.id } : {}),
      };
      for (const e of members) e.arrayMeta = restoredMeta;
      if (rebuilds(check, arrayId, members, byGroup)) {
        restored++;
        continue;
      }
    }
    for (const e of members) delete e.arrayMeta;
    released++;
  }
  return { restored, released };
}
