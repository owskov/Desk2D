import { type CamContour, analyzeCamContours, expandPartsWithHoles, isCamMarkingEntity, resolveCamContourIds } from '@cam/camOps';
import { isEntityVisible } from '@core/colors';
import { collectModelOnlyBlockNames, entityBBox, resolveInsertEntities } from '@core/entityOps';
import type { CadDocument, CadEntity } from '@core/types';
import { pointInPolygon } from '@geom/index';

export interface LaserCount { parts: number; holes: number }
export interface LaserSelection {
  whole: LaserCount;
  selected: (LaserCount & { addedHoles: number; doc: CadDocument }) | null;
}

/** Analyse block contents in world coordinates, but keep the original inserts in the file. */
export function laserSelection(doc: CadDocument, selectedIds: ReadonlySet<string>): LaserSelection {
  const parent = new Map<string, string>();
  const model = doc.entities.some(e => e.type === 'insert') ? {
    ...doc,
    entities: doc.entities.flatMap((e): CadEntity[] => {
      if (e.type !== 'insert') return [e];
      if (!isEntityVisible(e, doc)) return [];
      return resolveInsertEntities(e, doc).map((child, i) => {
        const id = e.id + '/laser/' + i;
        parent.set(id, e.id);
        return { ...child, id };
      });
    }),
  } : doc;
  const analysis = analyzeCamContours(model);
  const owner = (id: string) => parent.get(id) ?? id;
  const picked = model.entities.filter(e => selectedIds.has(owner(e.id))).map(e => e.id);
  const chosen = resolveCamContourIds(model, picked);
  const expanded = new Set(expandPartsWithHoles(model, chosen));
  const whole = { parts: 0, holes: 0 };
  const count = { parts: 0, holes: 0 };
  const include = new Set<string>();
  for (const c of analysis.contours) {
    const kind = c.depth % 2 ? 'holes' : 'parts';
    whole[kind]++;
    if (!expanded.has(c.id)) continue;
    count[kind]++;
    for (const id of c.sourceEntityIds) include.add(owner(id));
  }
  if (!include.size) return { whole, selected: null };

  // Match nesting: assign a mark by its centre to the innermost contour. Do not copy a
  // neighbouring sign's label, a label in a cut-out or a mark on an unselected island.
  for (const e of model.entities) {
    if (include.has(owner(e.id)) || !(e.type === 'text' || e.type === 'mtext' || isCamMarkingEntity(e))) continue;
    if (!isEntityVisible(e, model)) continue;
    const b = entityBBox(e, model);
    const p = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    let inner: CamContour | undefined;
    for (const c of analysis.contours) {
      if (inner && inner.depth >= c.depth) continue;
      if (p.x < c.bbox.minX || p.y < c.bbox.minY || p.x > c.bbox.maxX || p.y > c.bbox.maxY) continue;
      if (pointInPolygon(p, c.ring)) inner = c;
    }
    if (inner && inner.depth % 2 === 0 && expanded.has(inner.id)) include.add(owner(e.id));
  }
  // Keep the extras available to the checkbox until the scope and extras have both been chosen.
  const entities = doc.entities.filter(e => include.has(e.id) || e.type === 'dimension');
  return { whole, selected: { ...count, addedHoles: expanded.size - chosen.length, doc: { ...doc, entities } } };
}

/** The writer also emits unused blocks. Remove definitions from unselected parts and omitted sheets. */
export function retainLaserBlocks(doc: CadDocument): CadDocument {
  const { entities } = doc;
  const paper = doc.layouts.flatMap(l => l.paperEntities ?? []);
  const used = collectModelOnlyBlockNames({ ...doc, entities: entities.concat(paper), layouts: [] });
  const blocks = Object.fromEntries(Object.entries(doc.blocks).filter(([name]) => used.has(name)));
  return { ...doc, blocks };
}
