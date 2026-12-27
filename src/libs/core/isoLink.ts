/**
 * ISOLINK (F-014, Preview): linked (associative) iso views.
 *
 * A link stores its originals (`sourceIds`), the projection, a FIXED projection origin (`sourceOrigin`) and the
 * view's `placementOffset`. Its members are ordinary 2D entities with deterministic ids (`<link>.<source>.<n>`) and
 * `isoLinkId`, so dimensions on the view keep their references while the originals change.
 *
 * `syncIsoLinks(prev, next)` runs inside every committed edit (the same Ctrl+Z step as the edit itself):
 * - edited originals -> their projected pieces are regenerated (other pieces stay put: the origin never moves);
 * - all originals moved together -> the view stays where it is;
 * - the whole view moved -> only `placementOffset` changes (the link is kept);
 * - any other edit of the view itself -> undone, with a warning (`blockedLinkId` lets the UI offer the 1-click actions);
 * - TRIM / BREAK / FILLET / CHAMFER / EXPLODE pieces of an original become originals too;
 * - deleting all originals (or the whole view) removes the link.
 *
 * Nothing here runs in render, hit-test or snap loops.
 */
import { type Point2D, type Projection2DMode, bboxCenter, bboxUnion, emptyBBox, isBBoxValid, sampleEllipse } from '@geom/index';
import type { CadDocument, CadEntity, IsoLinkDef } from './types';
import { createId, entityBBox, entityDistanceToPoint, resolveInsertEntities, sourcesOfReplacement, translateEntity } from './entityOps';
import { projectEntityToPieces2D } from './v5Ops';
import { priorIsoSources } from './isoSourceCleanup';
import { ISOLINK_TEXT, isoLinkText } from './isoLinkText';

export const ISO_LINK_MODES: readonly Projection2DMode[] = [
  'iso-top', 'iso-left', 'iso-right', 'dimetric', 'cabinet', 'cavalier', 'cylinder',
];

/** Messages shared by the sync and the ISOLINK command (and asserted by tests); translated via `isoLinkText`. */
export const ISOLINK_MSG = {
  blocked: ISOLINK_TEXT.blocked,
  sourcesDeleted: ISOLINK_TEXT.sourcesDeleted,
  viewDeleted: ISOLINK_TEXT.viewDeleted,
  cycle: ISOLINK_TEXT.cycle,
} as const;

const PROVENANCE_KEYS = [
  'dxfHandle', 'importedZ', 'arrayMeta', 'groupId', 'camKerf', 'cutListMeta', 'slotMeta', 'filletMemory', 'wallJamb',
] as const;

/** Entity types whose new pieces can be adopted as originals after TRIM / BREAK / FILLET / EXPLODE. */
const ADOPTABLE = new Set<CadEntity['type']>(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);

export function isoMemberId(linkId: string, sourceId: string, index: number): string {
  return `${linkId}.${sourceId}.${index}`;
}

/** True for a generated member of `linkId` (a COPY of a member gets a new id and is a free object). */
export function isIsoLinkMember(e: CadEntity, linkId?: string): boolean {
  const id = linkId ?? e.isoLinkId;
  return !!id && e.isoLinkId === id && e.id.startsWith(`${id}.`);
}

/**
 * Objects that are picked together: a group, or the members of one linked iso view (a click on any line of the
 * view selects the whole view, so Move / Delete act on the view and it is clear the lines belong together).
 */
export function selectionUnitKey(e: CadEntity): string | undefined {
  if (e.groupId) return e.groupId;
  return e.isoLinkId && isIsoLinkMember(e) ? `isolink:${e.isoLinkId}` : undefined;
}

export function getIsoLink(doc: CadDocument, linkId: string): IsoLinkDef | undefined {
  return doc.isoLinks?.find((l) => l.id === linkId);
}

/** The link owning this entity as a member (undefined for originals and free objects). */
export function isoLinkOfEntity(doc: CadDocument, e: CadEntity | undefined): IsoLinkDef | undefined {
  if (!e || !e.isoLinkId || !isIsoLinkMember(e)) return undefined;
  return getIsoLink(doc, e.isoLinkId);
}

export function isoLinkMemberIds(doc: CadDocument, linkId: string): string[] {
  return doc.entities.filter((e) => isIsoLinkMember(e, linkId)).map((e) => e.id);
}

function finishMember(piece: CadEntity, link: IsoLinkDef): CadEntity {
  const moved = link.placementOffset.x !== 0 || link.placementOffset.y !== 0
    ? translateEntity(piece, link.placementOffset.x, link.placementOffset.y)
    : piece;
  const out = { ...moved, isoLinkId: link.id } as CadEntity & Record<string, unknown>;
  for (const k of PROVENANCE_KEYS) delete out[k];
  return out as CadEntity;
}

/** World-space parts of one original (block inserts through their block geometry, nested blocks included). */
function sourceParts(src: CadEntity, doc: CadDocument): readonly CadEntity[] {
  if (src.type !== 'insert') return [src];
  return resolveInsertEntities(src, doc, 0, new Set(), undefined, undefined, { applyLayerVisibility: false });
}

/** The members a link should have now (deterministic ids, projection about the fixed origin, then the offset). */
export function buildIsoLinkMembers(link: IsoLinkDef, byId: ReadonlyMap<string, CadEntity>, doc: CadDocument): CadEntity[] {
  const out: CadEntity[] = [];
  const cylinderRadius = link.cylinderRadius ?? 100;
  for (const sid of link.sourceIds) {
    const src = byId.get(sid);
    if (!src || isIsoLinkMember(src, link.id)) continue;
    let k = 0;
    const makeId = () => isoMemberId(link.id, sid, k++);
    for (const part of sourceParts(src, doc)) {
      for (const piece of projectEntityToPieces2D(part, { origin: link.sourceOrigin, mode: link.mode, cylinderRadius, makeId })) {
        out.push(finishMember(piece, link));
      }
    }
  }
  return out;
}

function projectsToSomething(src: CadEntity, doc: CadDocument, mode: Projection2DMode): boolean {
  const ctx = { origin: { x: 0, y: 0 }, mode, cylinderRadius: 100, makeId: () => 'probe' };
  return sourceParts(src, doc).some((p) => projectEntityToPieces2D(p, ctx).length > 0);
}

// ---------------------------------------------------------------------------
// Comparison helpers
// ---------------------------------------------------------------------------

function approxEqual(a: unknown, b: unknown, tol: number, depth = 0): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol;
  if (depth > 6 || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!approxEqual(a[i], bb[i], tol, depth + 1)) return false;
    return true;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  for (const k in ao) if (ao[k] !== undefined && !approxEqual(ao[k], bo[k], tol, depth + 1)) return false;
  for (const k in bo) if (bo[k] !== undefined && ao[k] === undefined) return false;
  return true;
}

function tolFor(doc: CadDocument, entities: readonly CadEntity[]): number {
  let bb = emptyBBox();
  for (const e of entities) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  const size = isBBoxValid(bb) ? Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY, 1) : 1;
  return size * 1e-9;
}

/** Common translation that turns every `before` object into the matching `after` object, else null. */
function rigidDelta(before: readonly CadEntity[], after: readonly CadEntity[], doc: CadDocument): Point2D | null {
  if (before.length === 0 || before.length !== after.length) return null;
  const afterById = new Map(after.map((e) => [e.id, e]));
  let d: Point2D | null = null;
  for (const b of before) {
    const a = afterById.get(b.id);
    if (!a) return null;
    if (!d && a !== b) {
      const bb = entityBBox(b, doc);
      const ab = entityBBox(a, doc);
      if (!isBBoxValid(bb) || !isBBoxValid(ab)) return null;
      d = { x: ab.minX - bb.minX, y: ab.minY - bb.minY };
    }
  }
  if (!d) return { x: 0, y: 0 };
  const tol = tolFor(doc, before) * 1e3;
  for (const b of before) {
    const a = afterById.get(b.id)!;
    if (!approxEqual(translateEntity(b, d.x, d.y), a, tol)) return null;
  }
  return Math.hypot(d.x, d.y) <= tol ? null : d;
}

function sameMembers(curr: readonly CadEntity[], expected: readonly CadEntity[], tol: number): boolean {
  if (curr.length !== expected.length) return false;
  for (let i = 0; i < curr.length; i++) {
    if (curr[i].id !== expected[i].id || !approxEqual(curr[i], expected[i], tol)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// TRIM / BREAK / FILLET / EXPLODE pieces
// ---------------------------------------------------------------------------

function endPoints(e: CadEntity): Point2D[] {
  switch (e.type) {
    case 'line':
      return [e.p1, e.p2];
    case 'arc':
      return [
        { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) },
        { x: e.center.x + e.radius * Math.cos(e.endAngle), y: e.center.y + e.radius * Math.sin(e.endAngle) },
      ];
    case 'polyline':
      return !e.closed && e.vertices.length >= 2 ? [e.vertices[0], e.vertices[e.vertices.length - 1]] : [];
    default:
      return [];
  }
}

function samplePoints(e: CadEntity): Point2D[] {
  switch (e.type) {
    case 'line':
      return [e.p1, e.p2, { x: (e.p1.x + e.p2.x) / 2, y: (e.p1.y + e.p2.y) / 2 }];
    case 'arc': {
      let sweep = e.clockwise ? e.startAngle - e.endAngle : e.endAngle - e.startAngle;
      while (sweep < 0) sweep += Math.PI * 2;
      const mid = e.startAngle + (e.clockwise ? -sweep / 2 : sweep / 2);
      return [...endPoints(e), { x: e.center.x + e.radius * Math.cos(mid), y: e.center.y + e.radius * Math.sin(mid) }];
    }
    case 'circle':
      return [0, 1, 2, 3].map((i) => ({ x: e.center.x + e.radius * Math.cos((i * Math.PI) / 2), y: e.center.y + e.radius * Math.sin((i * Math.PI) / 2) }));
    case 'polyline':
      return e.vertices.map((v) => ({ x: v.x, y: v.y }));
    case 'spline':
      return e.points.length ? [e.points[0], e.points[e.points.length - 1]] : [];
    case 'ellipse':
      return sampleEllipse(e, 16);
    default:
      return [];
  }
}

function liesOn(cand: CadEntity, old: CadEntity, prevDoc: CadDocument, tol: number): boolean {
  const pts = samplePoints(cand);
  if (pts.length === 0) return false;
  const parts = old.type === 'insert' ? sourceParts(old, prevDoc) : [old];
  return pts.every((p) => parts.some((part) => entityDistanceToPoint(part, p, prevDoc) <= tol));
}

/**
 * New objects made in the same edit that changed or removed originals: pieces lying on an old original (TRIM, BREAK,
 * EXPLODE, JOIN) or joining the new ends of two changed originals (FILLET / CHAMFER arcs and lines).
 */
function adoptDerived(
  changed: readonly string[],
  added: readonly CadEntity[],
  prevById: ReadonlyMap<string, CadEntity>,
  byId: ReadonlyMap<string, CadEntity>,
  prevDoc: CadDocument,
): string[] {
  const olds = changed.map((id) => prevById.get(id)).filter((e): e is CadEntity => !!e && (ADOPTABLE.has(e.type) || e.type === 'insert'));
  if (olds.length === 0) return [];
  const tol = Math.max(tolFor(prevDoc, olds) * 1e4, 1e-9);
  const newEnds = changed.flatMap((id) => {
    const e = byId.get(id);
    return e ? endPoints(e) : [];
  });
  const out: string[] = [];
  for (const cand of added) {
    const onOld = olds.some((old) => liesOn(cand, old, prevDoc, tol));
    const ends = endPoints(cand);
    const joinsChanged =
      ends.length === 2 && ends.every((p) => newEnds.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= tol));
    if (onOld || joinsChanged) out.push(cand.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dependency order and cycle guard
// ---------------------------------------------------------------------------

function ownerLinkId(e: CadEntity | undefined): string | undefined {
  return e && isIsoLinkMember(e) ? e.isoLinkId : undefined;
}

function sortLinks(links: readonly IsoLinkDef[], byId: ReadonlyMap<string, CadEntity>): { ordered: IsoLinkDef[]; cyclic: Set<string> } {
  const ids = new Set(links.map((l) => l.id));
  const deps = new Map<string, Set<string>>();
  for (const l of links) {
    const d = new Set<string>();
    for (const sid of l.sourceIds) {
      const owner = ownerLinkId(byId.get(sid));
      if (owner && ids.has(owner)) d.add(owner);
    }
    deps.set(l.id, d);
  }
  const ordered: IsoLinkDef[] = [];
  const done = new Set<string>();
  let progress = true;
  while (progress && done.size < links.length) {
    progress = false;
    for (const l of links) {
      if (done.has(l.id)) continue;
      if ([...deps.get(l.id)!].every((d) => done.has(d) && d !== l.id)) {
        ordered.push(l);
        done.add(l.id);
        progress = true;
      }
    }
  }
  return { ordered, cyclic: new Set(links.filter((l) => !done.has(l.id)).map((l) => l.id)) };
}

/** True when `linkId` (transitively) uses members of `otherId` as originals. */
function dependsOn(doc: CadDocument, linkId: string, otherId: string, seen = new Set<string>()): boolean {
  if (linkId === otherId) return true;
  if (seen.has(linkId)) return false;
  seen.add(linkId);
  const link = getIsoLink(doc, linkId);
  if (!link) return false;
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  for (const sid of link.sourceIds) {
    const owner = ownerLinkId(byId.get(sid));
    if (owner && dependsOn(doc, owner, otherId, seen)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Sync (runs in commitDocChange)
// ---------------------------------------------------------------------------

export interface IsoLinkSyncResult {
  doc: CadDocument;
  warnings: string[];
  /** A direct edit of this linked view was undone: the UI offers the 1-click link actions for it. */
  blockedLinkId?: string;
}

export function syncIsoLinks(prev: CadDocument | null | undefined, next: CadDocument): IsoLinkSyncResult {
  const links = next.isoLinks;
  if (!links || links.length === 0) return { doc: next, warnings: [] };
  if (prev && prev.entities === next.entities && prev.blocks === next.blocks && prev.isoLinks === next.isoLinks) {
    return { doc: next, warnings: [] };
  }
  // BLOCK can remove every member at once. Do not mistake moving them into a
  // definition for an intentional erase, even if the command keeps the originals.
  if (prev && prev.blocks !== next.blocks) {
    for (const [name, block] of Object.entries(next.blocks)) {
      if (prev.blocks[name] === block) continue;
      const member = block.entities.find(e => e.isoLinkId && links.some(l => l.id === e.isoLinkId));
      if (member) return { doc: prev, warnings: [ISOLINK_MSG.blocked], blockedLinkId: member.isoLinkId };
    }
  }
  const prevById = prev ? new Map(prev.entities.map((e) => [e.id, e])) : undefined;
  const byId = new Map(next.entities.map((e) => [e.id, e]));
  const prevLinks = new Map((prev?.isoLinks ?? []).map((l) => [l.id, l]));
  const membersByLink = new Map<string, CadEntity[]>();
  for (const e of next.entities) {
    if (e.isoLinkId && isIsoLinkMember(e)) {
      const list = membersByLink.get(e.isoLinkId);
      if (list) list.push(e);
      else membersByLink.set(e.isoLinkId, [e]);
    }
  }
  const prevMembersByLink = new Map<string, CadEntity[]>();
  for (const e of prev?.entities ?? []) {
    if (e.isoLinkId && isIsoLinkMember(e)) {
      const list = prevMembersByLink.get(e.isoLinkId);
      if (list) list.push(e);
      else prevMembersByLink.set(e.isoLinkId, [e]);
    }
  }
  const fresh = prevById ? next.entities.filter(e => !prevById.has(e.id)) : [];
  const added = fresh.filter(e => !e.isoLinkId && ADOPTABLE.has(e.type) && !sourcesOfReplacement(e));
  const replacements = fresh.filter(e => !e.isoLinkId && sourcesOfReplacement(e));
  const warnings: string[] = [];
  const { ordered, cyclic } = sortLinks(links, byId);
  const replace = new Map<string, CadEntity[]>();
  // Carry exact JOIN/EXPLODE inputs across projection levels for this edit only.
  const projectedFrom = new Map<string, string[]>();
  const removed = new Set<string>();
  const resultLinks = new Map<string, IsoLinkDef>();

  for (const original of ordered) {
    let link = original;
    const prevLink = prevLinks.get(link.id);
    const curr = membersByLink.get(link.id) ?? [];
    const prevMembers = prevMembersByLink.get(link.id) ?? [];
    const userEdit = !!prev && prevLink === link;

    // Removing all members is an erase only if no replacement geometry survives.
    // EXPLODE, JOIN and BREAK must not turn a view into ordinary cut paths.
    if (prev && prevMembers.length && !curr.length &&
        (fresh.length || prevMembers.some(e => byId.has(e.id)))) {
      return { doc: prev, warnings: [ISOLINK_MSG.blocked], blockedLinkId: link.id };
    }

    // 1. Originals: prefer exact source IDs (including text and nested inserts)
    // over geometric inference. Never absorb an unselected edge into a view.
    if (prev && replacements.length) {
      const sources = new Set(link.sourceIds);
      const extra: string[] = [];
      for (const piece of replacements) {
        const ids = sourcesOfReplacement(piece)!;
        if (!ids.some(id => sources.has(id) && !byId.has(id))) continue;
        if (!ids.every(id => sources.has(id))) {
          return { doc: prev, warnings: [isoLinkText('partialOutline')], blockedLinkId: link.id };
        }
        if (projectsToSomething(piece, next, link.mode)) extra.push(piece.id);
      }
      if (extra.length) link = { ...link, sourceIds: [...link.sourceIds, ...extra] };
    }
    // A regenerated upstream view can replace one member with several. Restrict
    // candidates to that view so coincident independent drawings cannot leak in.
    if (prev && prevById && replace.size) {
      const extra = new Set<string>();
      const dependencies = new Map<string, string[]>();
      for (const id of link.sourceIds) {
        const old = prevById.get(id);
        if (!old?.isoLinkId || !replace.has(old.isoLinkId) || old === byId.get(id)) continue;
        const group = dependencies.get(old.isoLinkId);
        if (group) group.push(id);
        else dependencies.set(old.isoLinkId, [id]);
      }
      for (const [owner, changedMembers] of dependencies) {
        const pieces = replace.get(owner)!;
        const selected = new Set(link.sourceIds);
        const inferred: CadEntity[] = [];
        for (const piece of pieces) {
          if (prevById.has(piece.id)) continue;
          const inputs = projectedFrom.get(piece.id);
          if (!inputs) inferred.push(piece);
          else if (inputs.some(id => selected.has(id))) {
            if (!inputs.every(id => selected.has(id))) {
              return { doc: prev, warnings: [isoLinkText('partialOutline')], blockedLinkId: link.id };
            }
            extra.add(piece.id);
          }
        }
        const all = prevMembersByLink.get(owner)?.every(e => selected.has(e.id));
        const ids = all ? inferred.map(e => e.id) : adoptDerived(changedMembers, inferred, prevById, byId, prev);
        for (const id of ids) extra.add(id);
      }
      if (extra.size) link = { ...link, sourceIds: [...link.sourceIds, ...extra] };
    }
    const changed = prevById ? link.sourceIds.filter((id) => prevById.get(id) !== byId.get(id)) : [];
    if (changed.length > 0 && added.length > 0 && prev) {
      const extra = adoptDerived(changed, added, prevById!, byId, prev);
      if (extra.length) link = { ...link, sourceIds: [...link.sourceIds, ...extra] };
    }
    const alive = link.sourceIds.filter((id) => {
      const e = byId.get(id);
      return !!e && !isIsoLinkMember(e, link.id);
    });
    if (alive.length === 0) {
      removed.add(link.id);
      // Later links in dependency order must see the deletion in this same edit.
      for (const member of curr) byId.delete(member.id);
      warnings.push(ISOLINK_MSG.sourcesDeleted);
      continue;
    }
    if (alive.length !== link.sourceIds.length) {
      // ERASE of some originals (not TRIM / BREAK, whose pieces were adopted above): say why the view lost objects too.
      if (userEdit && link === original) warnings.push(isoLinkText('originalsDropped', { n: link.sourceIds.length - alive.length }));
      link = { ...link, sourceIds: alive };
    }

    // 2. Edits made directly to the view.
    let moved: Point2D | null = null;
    if (userEdit && (curr.length !== prevMembers.length || curr.some((m) => prevById!.get(m.id) !== m))) {
      if (curr.length === 0) {
        removed.add(link.id);
        warnings.push(ISOLINK_MSG.viewDeleted);
        continue;
      }
      moved = rigidDelta(prevMembers, curr, next);
      if (!moved) {
        // Reject the whole command, including by-products such as a FILLET arc. Returning
        // the original snapshot also keeps Undo, Redo and the drawing's dirty flag intact.
        return { doc: prev, warnings: [ISOLINK_MSG.blocked], blockedLinkId: link.id };
      }
    }

    // 3. All originals moved together: keep the view where it is (or where the user moved it).
    if (userEdit && changed.length === link.sourceIds.length && link.sourceIds.length === original.sourceIds.length) {
      const before = link.sourceIds.map((id) => prevById!.get(id)).filter((e): e is CadEntity => !!e);
      const after = link.sourceIds.map((id) => byId.get(id)!);
      const d = before.length === after.length ? rigidDelta(before, after, next) : null;
      if (d && (d.x !== 0 || d.y !== 0)) {
        link = {
          ...link,
          sourceOrigin: { x: link.sourceOrigin.x + d.x, y: link.sourceOrigin.y + d.y },
          placementOffset: { x: link.placementOffset.x - d.x, y: link.placementOffset.y - d.y },
        };
      }
    }
    if (moved) link = { ...link, placementOffset: { x: link.placementOffset.x + moved.x, y: link.placementOffset.y + moved.y } };

    // 4. Regenerate (keeps the current objects when nothing changed, so there is no churn).
    const expected = buildIsoLinkMembers(link, byId, next);
    const tol = tolFor(next, expected) * 1e3;
    if (!sameMembers(curr, expected, tol)) {
      // Keep the objects that did not change (no churn for undo memory, render caches and dimension sync).
      const currById = new Map(curr.map((m) => [m.id, m]));
      for (let i = 0; i < expected.length; i++) {
        const old = currById.get(expected[i].id);
        if (old && approxEqual(old, expected[i], tol)) expected[i] = old;
      }
      replace.set(link.id, expected);
      for (const m of curr) byId.delete(m.id);
      for (const m of expected) byId.set(m.id, m);
      if (prevById && links.length > 1) {
        for (const sid of link.sourceIds) {
          if (prevById.has(sid) && original === prevLink) continue;
          const src = byId.get(sid);
          const inputs = projectedFrom.get(sid) ?? (src && sourcesOfReplacement(src)) ?? [sid];
          const prior: string[] = [];
          const previous = original === prevLink ? inputs : inputs.flatMap(id => priorIsoSources(original, id));
          for (const id of previous) {
            for (let k = 0; prevById.has(isoMemberId(link.id, id, k)); k++) prior.push(isoMemberId(link.id, id, k));
          }
          if (!prior.length) continue;
          for (let k = 0; byId.has(isoMemberId(link.id, sid, k)); k++) {
            projectedFrom.set(isoMemberId(link.id, sid, k), prior);
          }
        }
      }
    }
    resultLinks.set(link.id, link);
  }
  // A new dimension attached to a view measures the drawn length: say so once, when it is placed.
  if (prevById) {
    for (const e of next.entities) {
      if (e.type !== 'dimension' || prevById.has(e.id)) continue;
      const refs = [e.assocRef1, e.assocRef2, e.assocRef3];
      if (refs.some((r) => { const t = r && byId.get(r.entityId); return !!t && !!t.isoLinkId && isIsoLinkMember(t); })) {
        warnings.push(isoLinkText('dimOnView'));
        break;
      }
    }
  }
  // A new object drawn inside a linked part is not in its view by itself: say how to include it.
  // Some commands (e.g. Geometry Doctor) already supplied the replacement IDs.
  // Check final memberships, including geometry shared by several projections.
  const sources = new Set<string>();
  if (added.length) for (const l of resultLinks.values()) for (const id of l.sourceIds) sources.add(id);
  const free = added.filter(e => !sources.has(e.id));
  if (free.length > 0) {
    const boxes = [...resultLinks.values()].map((l) => {
      let bb = emptyBBox();
      for (const id of l.sourceIds) {
        const e = byId.get(id);
        if (e) bb = bboxUnion(bb, entityBBox(e, next));
      }
      return bb;
    });
    const inside = free.some((e) => {
      const c = bboxCenter(entityBBox(e, next));
      return boxes.some((bb) => isBBoxValid(bb) && c.x > bb.minX && c.x < bb.maxX && c.y > bb.minY && c.y < bb.maxY);
    });
    if (inside) warnings.push(isoLinkText('notInView'));
  }
  if (cyclic.size > 0) {
    warnings.push(ISOLINK_MSG.cycle);
    for (const l of links) if (cyclic.has(l.id)) resultLinks.set(l.id, l);
  }

  const linksChanged = removed.size > 0 || links.some((l) => resultLinks.get(l.id) !== l);
  const known = new Set(resultLinks.keys());
  const stray = next.entities.some((e) => e.isoLinkId && (!isIsoLinkMember(e) || !known.has(e.isoLinkId)) && !removed.has(e.isoLinkId));
  if (replace.size === 0 && !linksChanged && !stray) return { doc: next, warnings };

  const entities: CadEntity[] = [];
  const emitted = new Set<string>();
  let copies = 0;
  for (const e of next.entities) {
    const lid = e.isoLinkId;
    if (!lid) {
      entities.push(e);
      continue;
    }
    if (isIsoLinkMember(e) && removed.has(lid)) continue;
    if (isIsoLinkMember(e) && known.has(lid)) {
      const rep = replace.get(lid);
      if (!rep) entities.push(e);
      else if (!emitted.has(lid)) {
        emitted.add(lid);
        entities.push(...rep);
      }
      continue;
    }
    // A copy of a member, or a member of a link that no longer exists: a free object.
    if (known.has(lid) && !isIsoLinkMember(e)) copies++;
    const free = { ...e } as CadEntity;
    delete free.isoLinkId;
    entities.push(free);
  }
  if (copies > 0) warnings.push(isoLinkText('copyPlain', { n: copies }));
  for (const [lid, rep] of replace) if (!emitted.has(lid)) entities.push(...rep);
  const outLinks = links.filter((l) => resultLinks.has(l.id)).map((l) => resultLinks.get(l.id)!);
  return {
    doc: { ...next, entities, isoLinks: outLinks.length ? outLinks : undefined },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Operations used by the ISOLINK command
// ---------------------------------------------------------------------------

export interface IsoLinkCreateResult {
  doc: CadDocument;
  link?: IsoLinkDef;
  memberIds: string[];
  skippedTypes: string[];
}

/** Projection origin: centre of the originals (hidden ones included), fixed from now on. */
export function isoLinkOrigin(doc: CadDocument, sources: readonly CadEntity[]): Point2D {
  let bb = emptyBBox();
  for (const e of sources) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return isBBoxValid(bb) ? bboxCenter(bb) : { x: 0, y: 0 };
}

/** Originals usable for a link: existing, projectable objects (members of other views allowed: chains are fine). */
export function isoLinkUsableSources(doc: CadDocument, ids: readonly string[], mode: Projection2DMode): { usable: CadEntity[]; skippedTypes: string[] } {
  const set = new Set(ids);
  const usable: CadEntity[] = [];
  const skipped = new Set<string>();
  for (const e of doc.entities) {
    if (!set.has(e.id)) continue;
    if (projectsToSomething(e, doc, mode)) usable.push(e);
    else skipped.add(e.type);
  }
  return { usable, skippedTypes: [...skipped] };
}

/** Members a new link would get (offset 0) — the placement ghost. */
export function previewIsoLink(
  doc: CadDocument,
  sourceIds: readonly string[],
  mode: Projection2DMode,
  cylinderRadius?: number,
): { link: IsoLinkDef; members: CadEntity[]; skippedTypes: string[] } {
  const { usable, skippedTypes } = isoLinkUsableSources(doc, sourceIds, mode);
  const link: IsoLinkDef = {
    id: createId('isolink'),
    mode,
    ...(mode === 'cylinder' ? { cylinderRadius: cylinderRadius ?? 100 } : {}),
    sourceIds: usable.map((e) => e.id),
    sourceOrigin: isoLinkOrigin(doc, usable),
    placementOffset: { x: 0, y: 0 },
  };
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  return { link, members: buildIsoLinkMembers(link, byId, doc), skippedTypes };
}

/** Add a prepared link (from `previewIsoLink`) placed at `offset`; members go on top of the drawing. */
export function commitIsoLink(doc: CadDocument, prepared: IsoLinkDef, offset: Point2D): IsoLinkCreateResult {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const sourceIds = prepared.sourceIds.filter((id) => byId.has(id));
  if (sourceIds.length === 0) return { doc, memberIds: [], skippedTypes: [] };
  const link: IsoLinkDef = { ...prepared, sourceIds, placementOffset: { x: offset.x, y: offset.y } };
  const members = buildIsoLinkMembers(link, byId, doc);
  if (members.length === 0) return { doc, memberIds: [], skippedTypes: [] };
  return {
    doc: { ...doc, entities: [...doc.entities, ...members], isoLinks: [...(doc.isoLinks ?? []), link] },
    link,
    memberIds: members.map((m) => m.id),
    skippedTypes: [],
  };
}

function withLink(doc: CadDocument, link: IsoLinkDef): CadDocument {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const members = buildIsoLinkMembers(link, byId, doc);
  const entities: CadEntity[] = [];
  let placed = false;
  for (const e of doc.entities) {
    if (isIsoLinkMember(e, link.id)) {
      if (!placed) {
        entities.push(...members);
        placed = true;
      }
      continue;
    }
    entities.push(e);
  }
  if (!placed) entities.push(...members);
  return { ...doc, entities, isoLinks: (doc.isoLinks ?? []).map((l) => (l.id === link.id ? link : l)) };
}

export function setIsoLinkProjection(doc: CadDocument, linkId: string, mode: Projection2DMode, cylinderRadius?: number): CadDocument {
  const link = getIsoLink(doc, linkId);
  if (!link) return doc;
  const next: IsoLinkDef = { ...link, mode };
  if (mode === 'cylinder') next.cylinderRadius = cylinderRadius ?? link.cylinderRadius ?? 100;
  else delete next.cylinderRadius;
  return withLink(doc, next);
}

function bboxOfEntities(entities: readonly CadEntity[], doc: CadDocument) {
  let bb = emptyBBox();
  for (const e of entities) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

type Box = ReturnType<typeof emptyBBox>;
const overlaps = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/** World box of a link's originals and of its view (for zooming to both). */
export function isoLinkBounds(doc: CadDocument, linkId: string): { sources: Box; view: Box } | undefined {
  const link = getIsoLink(doc, linkId);
  if (!link) return undefined;
  const ids = new Set(link.sourceIds);
  return {
    sources: bboxOfEntities(doc.entities.filter((e) => ids.has(e.id)), doc),
    view: bboxOfEntities(doc.entities.filter((e) => isIsoLinkMember(e, linkId)), doc),
  };
}

/**
 * Switch projection from the ISOLINK actions: the new view keeps the centre of the old one, and if it would now
 * overlap the originals (a taller or wider projection) it is pushed clear on the side it was on.
 */
export function switchIsoLinkProjection(doc: CadDocument, linkId: string, mode: Projection2DMode, cylinderRadius?: number): CadDocument {
  const link = getIsoLink(doc, linkId);
  if (!link) return doc;
  const switched = setIsoLinkProjection(doc, linkId, mode, cylinderRadius);
  const before = isoLinkBounds(doc, linkId);
  const after = isoLinkBounds(switched, linkId);
  if (!before || !after || !isBBoxValid(before.view) || !isBBoxValid(after.view) || !isBBoxValid(before.sources)) return switched;
  const src = before.sources;
  const bc = bboxCenter(before.view);
  const ac = bboxCenter(after.view);
  let dx = bc.x - ac.x;
  let dy = bc.y - ac.y;
  if (!overlaps(before.view, src)) {
    const moved = { minX: after.view.minX + dx, maxX: after.view.maxX + dx, minY: after.view.minY + dy, maxY: after.view.maxY + dy };
    if (overlaps(moved, src)) {
      const sc = bboxCenter(src);
      const gap = Math.max(src.maxX - src.minX, src.maxY - src.minY, 1) * 0.15;
      if (Math.abs(bc.x - sc.x) >= Math.abs(bc.y - sc.y)) dx += bc.x >= sc.x ? src.maxX + gap - moved.minX : src.minX - gap - moved.maxX;
      else dy += bc.y >= sc.y ? src.maxY + gap - moved.minY : src.minY - gap - moved.maxY;
    }
  }
  if (dx === 0 && dy === 0) return switched;
  const next = getIsoLink(switched, linkId)!;
  return withLink(switched, { ...next, placementOffset: { x: next.placementOffset.x + dx, y: next.placementOffset.y + dy } });
}

export interface IsoLinkSourceChange {
  doc: CadDocument;
  changed: number;
  /** Plain-language ISOLINK log lines for objects that were not added / removed. */
  refused: string[];
}

export function addIsoLinkSources(doc: CadDocument, linkId: string, ids: readonly string[]): IsoLinkSourceChange {
  const link = getIsoLink(doc, linkId);
  if (!link) return { doc, changed: 0, refused: [isoLinkText('viewGone')] };
  const have = new Set(link.sourceIds);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const add: string[] = [];
  let own = 0;
  let cycle = 0;
  let unprojectable = 0;
  for (const id of ids) {
    const e = byId.get(id);
    if (!e || have.has(id)) continue;
    if (isIsoLinkMember(e, linkId)) {
      own++;
      continue;
    }
    const owner = ownerLinkId(e);
    if (owner && dependsOn(doc, owner, linkId)) {
      cycle++;
      continue;
    }
    if (!projectsToSomething(e, doc, link.mode)) {
      unprojectable++;
      continue;
    }
    add.push(id);
    have.add(id);
  }
  const refused: string[] = [];
  if (own) refused.push(isoLinkText('refusedOwn', { n: own }));
  if (cycle) refused.push(isoLinkText('refusedLoop', { n: cycle }));
  if (unprojectable) refused.push(isoLinkText('refusedUnprojectable', { n: unprojectable }));
  if (add.length === 0) return { doc, changed: 0, refused };
  return { doc: withLink(doc, { ...link, sourceIds: [...link.sourceIds, ...add] }), changed: add.length, refused };
}

export function removeIsoLinkSources(doc: CadDocument, linkId: string, ids: readonly string[]): IsoLinkSourceChange {
  const link = getIsoLink(doc, linkId);
  if (!link) return { doc, changed: 0, refused: [isoLinkText('viewGone')] };
  const drop = new Set(ids);
  const keep = link.sourceIds.filter((id) => !drop.has(id));
  const changed = link.sourceIds.length - keep.length;
  if (changed === 0) return { doc, changed: 0, refused: [isoLinkText('refusedNotOriginal')] };
  if (keep.length === 0) {
    return { doc, changed: 0, refused: [isoLinkText('refusedLastOriginal')] };
  }
  return { doc: withLink(doc, { ...link, sourceIds: keep }), changed, refused: [] };
}

/** Clipboard objects travel without link definitions, including across drawings. */
export function asPlainIsoCopy(entity: CadEntity): CadEntity {
  if (!entity.isoLinkId) return entity;
  const copy = { ...entity };
  delete copy.isoLinkId;
  return copy;
}

/** Make the view plain geometry (same objects and ids, no link). */
export function breakIsoLink(doc: CadDocument, linkId: string): CadDocument {
  if (!getIsoLink(doc, linkId)) return doc;
  const entities = doc.entities.map((e) => {
    if (e.isoLinkId !== linkId) return e;
    return asPlainIsoCopy(e);
  });
  const rest = (doc.isoLinks ?? []).filter((l) => l.id !== linkId);
  return { ...doc, entities, isoLinks: rest.length ? rest : undefined };
}

/** Validate untrusted `.f2d` data: keep only well-formed links (a bad link never makes a drawing unopenable). */
export function sanitizeIsoLinks(raw: unknown): IsoLinkDef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const isPt = (p: unknown): p is Point2D =>
    !!p && typeof p === 'object' && finite((p as Point2D).x) && finite((p as Point2D).y);
  const out: IsoLinkDef[] = [];
  const seen = new Set<string>();
  for (const l of raw.slice(0, 10_000)) {
    if (!l || typeof l !== 'object') continue;
    const r = l as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
    if (!ISO_LINK_MODES.includes(r.mode as Projection2DMode)) continue;
    if (!Array.isArray(r.sourceIds) || !r.sourceIds.every((s) => typeof s === 'string')) continue;
    if (!isPt(r.sourceOrigin) || !isPt(r.placementOffset)) continue;
    if (r.cylinderRadius !== undefined && !(finite(r.cylinderRadius) && r.cylinderRadius > 0)) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      mode: r.mode as Projection2DMode,
      ...(r.cylinderRadius !== undefined ? { cylinderRadius: r.cylinderRadius as number } : {}),
      sourceIds: [...(r.sourceIds as string[])],
      sourceOrigin: { x: r.sourceOrigin.x, y: r.sourceOrigin.y },
      placementOffset: { x: r.placementOffset.x, y: r.placementOffset.y },
    });
  }
  return out.length ? out : undefined;
}
