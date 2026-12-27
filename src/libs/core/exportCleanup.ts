import type { CadDocument, CadEntity, LineEntity } from './types';
import { applyAuditPlan, applyPreflightFix, getPreExportCheck, hasLiveZ, planAudit } from './compareDataQa';
import { isEntityLocked, isEntityVisible } from './colors';
import { joinEntities, recordReplacementSources } from './entityOps';
import { linkedEntityIds, overkillDocument } from './modifyOps';
import { mmPerUnit } from './v4SymbolLibrary';
import { hasCenterPattern } from './partCenters';

/** Only these known, translatable messages may be shown in the preview. */
export class ExportCleanupError extends Error {
  constructor(message:
    | 'Exit the review trace first'
    | 'Duplicate object identifiers. Run AUDIT before cleaning.'
    | 'Too many objects for combined cleanup. Run Overkill on smaller selections.'
    | 'Complex overlaps. Run Overkill on smaller selections first.'
  ) { super(message); }
}

/** Plan one immutable revision for both the panel and MCP. Never export as a side effect. */
export function planExportCleanup(source: CadDocument, join = false) {
  // entities is always model geometry. Sheet objects live separately in layouts[].paperEntities.
  if (source.activeTraceId) throw new ExportCleanupError('Exit the review trace first');
  // The same links OVERKILL keeps (constraints, associative dimensions and hatches, CAM, array, nesting, FILLET).
  const linked = linkedEntityIds(source);
  const editable = (e: CadEntity) => !e.isoLinkId && !linked.has(e.id) && !e.groupId && !e.camKerf && !e.cutListMeta &&
    !e.arrayMeta && !e.url && isEntityVisible(e, source) && !isEntityLocked(e, source);
  const editableEntities = source.entities.filter(editable);
  const safeIds = new Set(editableEntities.map(e => e.id));
  if (new Set(source.entities.map(e => e.id)).size !== source.entities.length) {
    throw new ExportCleanupError('Duplicate object identifiers. Run AUDIT before cleaning.');
  }
  // Restrict repairs too. The full audit also repairs numbers on locked and linked entities.
  const audit = planAudit({...source, entities:editableEntities});
  const deleteIds = new Set(audit.deletions.flatMap(i => i.entityId && safeIds.has(i.entityId) ? [i.entityId] : []));
  const repaired = applyAuditPlan(audit, deleteIds);
  let doc = source;
  if (repaired.repaired || repaired.deleted) {
    const fixed = new Map(repaired.doc.entities.map(e => [e.id,e]));
    doc = {...source, layers:repaired.doc.layers, entities:source.entities
      .filter(e => !deleteIds.has(e.id)).map(e => fixed.get(e.id) ?? e)};
  }
  const counts = { repaired: repaired.repaired, broken: repaired.deleted, zero: 0, flattened: 0, duplicates: 0, overlaps: 0, joined: 0 };
  const skipped: string[] = [];
  const checks = getPreExportCheck(doc);
  const zeros = new Set(checks.find(c => c.key === 'zeroLength')?.entityIds.filter(id => safeIds.has(id)));
  if (zeros.size) {
    counts.zero = zeros.size;
    doc = {...doc, entities: doc.entities.filter(e => !zeros.has(e.id))};
  }
  const z = checks.find(c => c.key === 'zDrift');
  if (z?.count) {
    const heights = new Set(z.entityIds);
    const targets = doc.entities.filter(e => heights.has(e.id) && safeIds.has(e.id) && e.type !== 'insert'
      && e.importedZ === undefined);
    const subset = {...doc, entities:targets, blocks:{}};
    if (hasLiveZ(subset, z.entityIds)) {
      const flat = applyPreflightFix(subset, 'flattenZ');
      const replacements = new Map(flat.doc.entities.map(e => [e.id,e]));
      doc = {...doc, entities:doc.entities.map(e => replacements.get(e.id) ?? e)};
      counts.flattened = flat.changed;
    }
    if (z.count > counts.flattened) skipped.push('Review imported, block or protected height values separately.');
  }
  const tol = 0.001 / mmPerUnit(source.settings.units);
  const canMerge = (e: CadEntity) => safeIds.has(e.id) && e.importedZ === undefined && !hasCenterPattern(e, doc);
  const candidates = doc.entities.filter(e => canMerge(e) &&
    (e.type === 'line' || e.type === 'circle' || (e.type === 'polyline' && e.closed)));
  // OVERKILL compares each segment against preceding geometry. Keep interactive work bounded.
  if (candidates.length * doc.entities.length > 25_000_000) {
    throw new ExportCleanupError('Too many objects for combined cleanup. Run Overkill on smaller selections.');
  }
  const buckets = new Map<string, Set<string>>();
  for (const e of candidates) {
    const key = JSON.stringify([e.colorAci,e.colorTrueColor,e.ltscale,e.transparency,e.plotStyleName,e.sectionStyleId,e.annotative]);
    if (!buckets.has(key)) buckets.set(key, new Set());
    buckets.get(key)!.add(e.id);
  }
  for (const ids of buckets.values()) {
    if (ids.size < 2) continue;
    // A late bridging segment can connect two earlier intervals. Recheck until stable.
    for (let round = 0; ; round++) {
      if (round === 8) throw new ExportCleanupError('Complex overlaps. Run Overkill on smaller selections first.');
      const pass = overkillDocument(doc, Math.min(tol, 1e-8), ids, true);
      doc = pass.doc;
      counts.duplicates += pass.removedCount;
      counts.overlaps += pass.mergedCount;
      if (!pass.mergedCount) break;
    }
  }
  if (join) {
    const groups = new Map<string, LineEntity[]>();
    for (const e of doc.entities) {
      if (e.type !== 'line' || !canMerge(e)) continue;
      const key = JSON.stringify([e.layer,e.color,e.linetype,e.lineweight,e.ltscale,e.colorAci,e.colorTrueColor,e.transparency,e.plotStyleName,e.sectionStyleId,e.annotative]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }
    const removed = new Set<string>();
    const additions = new Map<string, CadEntity>();
    for (const lines of groups.values()) {
      if (lines.length < 2) continue;
      // A junction has no unique path. Leave that style group to the user.
      const ends = lines.flatMap(e => [e.p1, e.p2]);
      if (ends.some(p => {
        let n = 0;
        for (const q of ends) {
          const dx = p.x-q.x, dy = p.y-q.y;
          if (dx*dx + dy*dy <= tol*tol && ++n > 2) return true;
        }
        return false;
      })) {
        skipped.push('Branching line ends. Join these paths individually.');
        continue;
      }
      const byId = new Map(lines.map(e => [e.id,e]));
      const result = joinEntities(lines, tol);
      result.joined.forEach((poly, i) => {
        if (poly.closed && poly.vertices.length < 3) return;
        const ids = result.consumedIdsByChain[i];
        const template = byId.get(ids.values().next().value!)!;
        const joined = {...poly, colorAci:template.colorAci, colorTrueColor:template.colorTrueColor,
          transparency:template.transparency, plotStyleName:template.plotStyleName,
          sectionStyleId:template.sectionStyleId, annotative:template.annotative};
        if (doc.isoLinks?.length) recordReplacementSources(joined, [...ids]);
        additions.set(template.id, joined);
        for (const id of ids) removed.add(id);
      });
    }
    if (removed.size) {
      counts.joined = removed.size;
      doc = {...doc, entities:doc.entities.filter(e => !removed.has(e.id) || additions.has(e.id)).map(e=>additions.get(e.id) ?? e)};
    }
  }
  const remaining = getPreExportCheck(doc).filter(c => c.count > 0 && c.key !== 'hidden')
    .map(c => ({key:c.key, title:c.title, count:c.count}));
  const after = new Map(doc.entities.map(e => [e.id,e]));
  const affected = source.entities.filter(e => after.get(e.id) !== e).map(e => e.id);
  return {doc, counts, affected, skipped, remaining, changed:doc !== source,
    before:source.entities.length, after:doc.entities.length};
}
