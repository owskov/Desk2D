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

// ---------------------------------------------------------------------------------------------------------------
// gruppe-navn-01: a group has a name the user can read, type and find again. GROUP gives a new group the next free
// number ("Group 3", in the app language) unless a name is typed; Properties and GROUP NAME rename it. Copies get the
// next free name ("Sofa" → "Sofa (2)", "Chair 1" → "Chair 2"), and a group left with one object or none after an
// edit is removed, so the last object is an ordinary object again.

/** The longest group name, as in a DXF/DWG dictionary key. */
export const GROUP_NAME_MAX = 255;

/** Why a typed group name cannot be used. */
export type GroupNameProblem =
  | { kind: 'empty' }
  | { kind: 'invalid'; chars: string }
  | { kind: 'long' }
  | { kind: 'taken'; name: string };

/** Number of objects in each group (model space and sheets). */
export function groupMemberCounts(doc: CadDocument): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of spaceLists(doc)) {
    for (const e of list) {
      const g = e.groupId;
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
    }
  }
  return counts;
}

const hasOwn = (o: object | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** The name shown for a group: its own name, or '' for a group without one (a file's `*A1` or an old drawing). */
export function groupName(doc: CadDocument, gid: string): string {
  const g = hasOwn(doc.groups, gid) ? doc.groups![gid] : undefined;
  if (!g || g.unnamed || !g.name || g.name.startsWith('*')) return '';
  return g.name;
}

const nameKey = (name: string) => name.trim().toLocaleUpperCase();

/** Upper-case names of the groups that have objects, except `except`. */
function usedGroupNames(doc: CadDocument, except?: string, counts = groupMemberCounts(doc)): Set<string> {
  const used = new Set<string>();
  for (const gid of counts.keys()) {
    if (gid === except) continue;
    const n = groupName(doc, gid);
    if (n) used.add(nameKey(n));
  }
  return used;
}

/** What is wrong with `typed` as the name of group `self` (or of a new group), or null when it can be used. */
export function checkGroupName(doc: CadDocument, typed: string, self?: string): GroupNameProblem | null {
  const name = typed.trim();
  if (!name) return { kind: 'empty' };
  const bad = name.match(BAD_NAME);
  if (bad || name.startsWith('*')) return { kind: 'invalid', chars: [...new Set(bad ?? ['*'])].join(' ') };
  if (name.length > GROUP_NAME_MAX) return { kind: 'long' };
  for (const gid of groupMemberCounts(doc).keys()) {
    const other = gid === self ? '' : groupName(doc, gid);
    if (other && nameKey(other) === nameKey(name)) return { kind: 'taken', name: other };
  }
  return null;
}

/** `base` itself when it is free, else the next free name: a trailing number counts up ("Chair 1" → "Chair 2",
 *  "Sofa (2)" → "Sofa (3)"), any other name gets " (2)", " (3)" … */
export function nextFreeGroupName(base: string, used: ReadonlySet<string>): string {
  const name = base.trim();
  if (!used.has(nameKey(name))) return name;
  const paren = /^(.*\S)\s*\((\d+)\)$/.exec(name);
  const plain = paren ? null : /^(.*\S)\s+(\d+)$/.exec(name);
  const stem = paren?.[1] ?? plain?.[1] ?? name;
  const make = (n: number) => (plain ? `${stem} ${n}` : `${stem} (${n})`);
  let n = Math.max(2, Number(paren?.[2] ?? plain?.[2] ?? 1) + 1);
  while (used.has(nameKey(make(n)))) n++;
  return make(n);
}

/** The name GROUP gives a new group without a typed name: `word` and the next number ("Group 3"). */
export function nextNumberedGroupName(doc: CadDocument, word: string): string {
  const used = usedGroupNames(doc);
  const stem = word.trim() || 'Group';
  const pattern = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(\\d+)$`, 'i');
  let max = 0;
  for (const key of used) {
    const m = pattern.exec(key);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let n = max + 1;
  while (used.has(nameKey(`${stem} ${n}`))) n++;
  return `${stem} ${n}`;
}

/** Group `gid` with the name `name` (checked by the caller). The group's other details stay. */
export function renameGroup(doc: CadDocument, gid: string, name: string): CadDocument {
  const old: GroupInfo | undefined = hasOwn(doc.groups, gid) ? doc.groups![gid] : undefined;
  const { unnamed: _unnamed, ...rest } = old ?? { name: '' };
  return { ...doc, groups: { ...(doc.groups ?? {}), [gid]: { ...rest, name: name.trim() } } };
}

/** The objects of group `gid` in the space lists, in drawing order. */
export function groupMemberIds(doc: CadDocument, gid: string): string[] {
  const out: string[] = [];
  for (const list of spaceLists(doc)) for (const e of list) if (e.groupId === gid) out.push(e.id);
  return out;
}

// A copied group (COPY, MIRROR, ARRAY, paste) gets a fresh id where the copy is made. Remember which group it copies,
// so the drawing can give it the next free name of that group when the copy is kept.

/** What `tidyGroups` changed: groups removed because one object or none was left (their names). */
export interface GroupTidy {
  doc: CadDocument;
  dissolved: string[];
}

/**
 * After an edit: a group that lost objects and has one or none left is removed (its last object keeps everything
 * else). Details of groups without objects are dropped. A group from before the edit keeps its name.
 */
export function tidyGroups(prev: CadDocument, next: CadDocument): GroupTidy {
  const counts = groupMemberCounts(next);
  const info = next.groups ?? {};
  const infoIds = Object.keys(info);
  if (!counts.size && !infoIds.length) return { doc: next, dissolved: [] };
  const before = groupMemberCounts(prev);
  const dissolve = new Set<string>();
  // A copy of one object of a group is an ordinary object, said nowhere.
  const quiet = new Set<string>();
  for (const [gid, n] of counts) {
    if (n > 1) continue;
    if ((before.get(gid) ?? 0) > n) dissolve.add(gid);
    else if (!before.has(gid) && !hasOwn(info, gid)) {
      dissolve.add(gid);
      quiet.add(gid);
    }
  }
  const groups: Record<string, GroupInfo> = {};
  let changed = false;
  const dissolved: string[] = [];
  // A group whose objects went into a block definition (BLOCK) keeps its details.
  const inBlocks = new Set<string>();
  for (const def of Object.values(next.blocks ?? {})) for (const e of def.entities ?? []) if (e.groupId) inBlocks.add(e.groupId);
  for (const gid of infoIds) {
    if (!counts.has(gid) && !dissolve.has(gid) && inBlocks.has(gid)) {
      groups[gid] = info[gid];
      continue;
    }
    if (!counts.has(gid) || dissolve.has(gid)) {
      changed = true;
      if (dissolve.has(gid) && !quiet.has(gid) && groupName(next, gid)) dissolved.push(groupName(next, gid));
      continue;
    }
    groups[gid] = info[gid];
  }
  if (!dissolve.size) return { doc: changed ? { ...next, groups } : next, dissolved };
  const strip = (list: readonly CadEntity[]): CadEntity[] | null => {
    if (!list.some((e) => e.groupId && dissolve.has(e.groupId))) return null;
    return list.map((e) => {
      if (!e.groupId || !dissolve.has(e.groupId)) return e;
      const { groupId: _g, ...rest } = e;
      return rest as CadEntity;
    });
  };
  const entities = strip(next.entities) ?? next.entities;
  const layouts = next.layouts?.some((l) => l.paperEntities && strip(l.paperEntities))
    ? next.layouts.map((l) => {
        const s = l.paperEntities ? strip(l.paperEntities) : null;
        return s ? { ...l, paperEntities: s } : l;
      })
    : next.layouts;
  return { doc: { ...next, entities, layouts, groups }, dissolved };
}
