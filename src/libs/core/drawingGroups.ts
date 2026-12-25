import type { CadDocument, CadEntity, GroupInfo } from './types';
import { createId } from './entityOps';

// grupper-lagtilstande-gem-01: GROUP only sets `groupId` on the objects. DXF and DWG keep groups as GROUP objects in
// the ACAD_GROUP dictionary, each with the handles of its objects. These helpers are shared by the DXF and DWG
// readers and writers, so both formats name, order and check groups the same way.
//
// Desk2D has one group per object. A file may put an object in several groups (that is also how nested groups are
// stored). Reading such a file keeps the object in the largest of its groups; the smaller group keeps its other
// objects. A group that is left with no objects is not kept. Both are said when the file is opened.

/** A group as stored in a DXF or DWG file. */
export interface FileGroup {
  name: string;
  description: string;
  unnamed: boolean;
  selectable: boolean;
  /** Handles of its objects, in the order of the file. */
  handles: readonly string[];
}

/** A group to write: its name in the ACAD_GROUP dictionary and its GROUP data. */
export interface GroupToWrite {
  id: string;
  name: string;
  description: string;
  unnamed: boolean;
  selectable: boolean;
  /** Object id → position in the group's own order (from the file it was read from), if it has one. */
  order?: ReadonlyMap<string, number>;
}

/** Groups that reading a file could not keep as they were, for the line said when it is opened. */
export interface GroupReadLoss {
  /** Groups that keep some objects and gave the others to a larger group (an object is in one group only). */
  shared: string[];
  /** Groups not kept: all their objects are in a larger group. */
  merged: string[];
  /** Groups not kept: they have no objects in the drawing. */
  empty: string[];
}

/** The lists Desk2D groups live in: model space and the sheets. Block definitions have no groups. */
function spaceLists(doc: CadDocument): readonly (readonly CadEntity[])[] {
  return [doc.entities, ...(doc.layouts ?? []).map(l => l.paperEntities ?? [])];
}

/** Characters a DXF/DWG dictionary key may not hold. */
const BAD_NAME = /[<>/\\":;?*|,=`\u0000-\u001f]/g;

/**
 * The groups of the drawing that have objects, in the order of `doc.groups` and then in drawing order, each with a
 * unique name. A group without a usable name is written unnamed (`*A1`, `*A2`, …), as a copied group is.
 */
export function groupsToWrite(doc: CadDocument): GroupToWrite[] {
  const live = new Set<string>();
  for (const list of spaceLists(doc)) for (const e of list) if (e.groupId) live.add(e.groupId);
  if (!live.size) return [];
  const info = doc.groups ?? {};
  const ids = [...Object.keys(info).filter(id => live.has(id)), ...[...live].filter(id => !Object.prototype.hasOwnProperty.call(info, id))];
  const used = new Set<string>();
  const out: GroupToWrite[] = [];
  let anon = 1;
  for (const id of ids) {
    const g: GroupInfo | undefined = Object.prototype.hasOwnProperty.call(info, id) ? info[id] : undefined;
    const clean = (g?.name ?? '').replace(BAD_NAME, '_').trim();
    let name = '';
    if (g && !g.unnamed && clean && !clean.startsWith('*')) {
      name = clean;
      for (let n = 2; used.has(name.toUpperCase()); n++) name = clean + ' (' + n + ')';
    }
    const unnamed = !name;
    if (unnamed) {
      while (used.has('*A' + anon)) anon++;
      name = '*A' + anon++;
    }
    used.add(name.toUpperCase());
    out.push({
      id, name, unnamed,
      description: typeof g?.description === 'string' ? g.description : '',
      selectable: g?.selectable !== false,
      ...(g?.members?.length ? { order: new Map(g.members.map((m, i) => [m, i])) } : {}),
    });
  }
  return out;
}

/** The written handles of a group in its own order: objects with a place in `order` first, then drawing order. */
export function orderGroupHandles(group: GroupToWrite, written: ReadonlyArray<{ id: string; handle: string }>): string[] {
  const order = group.order;
  if (!order) return written.map(w => w.handle);
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return written.map((w, i) => ({ ...w, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map(w => w.handle);
}

const label = (g: FileGroup) => JSON.stringify(g.name);

/**
 * Give the objects of the drawing the groups read from the file. `byHandle` finds the drawing objects (model space
 * and sheets) a file handle became. Sets `groupId` on them and fills `doc.groups` in the order of the file.
 */
export function applyFileGroups(doc: CadDocument, groups: readonly FileGroup[], byHandle: ReadonlyMap<string, readonly CadEntity[]>): GroupReadLoss {
  const loss: GroupReadLoss = { shared: [], merged: [], empty: [] };
  if (!groups.length) return loss;
  const members = groups.map(g => {
    const seen = new Set<CadEntity>();
    for (const h of g.handles) for (const e of byHandle.get(h.toUpperCase()) ?? []) seen.add(e);
    return [...seen];
  });
  // The largest group keeps a shared object (picking that object in a program with several groups per object
  // picks all its groups, so the largest is the closest match); ties go to the group that comes first in the file.
  const ranking = groups.map((_, i) => i).sort((a, b) => members[b].length - members[a].length || a - b);
  const owner = new Map<CadEntity, number>();
  for (const i of ranking) for (const e of members[i]) if (!owner.has(e)) owner.set(e, i);
  const ids = groups.map(() => createId('grp'));
  const info: Record<string, GroupInfo> = { ...(doc.groups ?? {}) };
  const position = new Map<CadEntity, number>();
  let n = 0;
  for (const list of spaceLists(doc)) for (const e of list) position.set(e, n++);
  groups.forEach((g, i) => {
    const kept = members[i].filter(e => owner.get(e) === i);
    if (!kept.length) {
      (members[i].length ? loss.merged : loss.empty).push(label(g));
      return;
    }
    if (kept.length < members[i].length) loss.shared.push(label(g));
    for (const e of kept) e.groupId = ids[i];
    const inDrawingOrder = kept.every((e, k) => k === 0 || (position.get(kept[k - 1]) ?? 0) < (position.get(e) ?? 0));
    info[ids[i]] = {
      name: g.name,
      ...(g.description ? { description: g.description } : {}),
      ...(g.selectable ? {} : { selectable: false }),
      ...(g.unnamed ? { unnamed: true } : {}),
      ...(inDrawingOrder ? {} : { members: kept.map(e => e.id) }),
    };
  });
  doc.groups = info;
  return loss;
}

/** True when reading lost a group or a group membership. */
export const hasGroupReadLoss = (loss: GroupReadLoss | undefined): loss is GroupReadLoss =>
  !!loss && (loss.shared.length > 0 || loss.merged.length > 0 || loss.empty.length > 0);
