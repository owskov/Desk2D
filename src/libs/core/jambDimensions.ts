import { dist, type Point2D } from '../geom/index';
import type { CadDocument, CadEntity, DimensionAssocRef, InsertEntity, LineEntity } from './types';
import { transformLocalBlockPoint } from './entityOps';

export function resolveJamb(doc: CadDocument, entity: CadEntity, ref: DimensionAssocRef) {
  if (entity.type !== 'insert' || ref.pointRole !== 'jamb' || !ref.jambPoint) return;
  const block = doc.blocks[entity.blockName];
  if (block) return transformLocalBlockPoint(ref.jambPoint, block, entity, doc);
}

/** A fitted door swaps its local jambs when the hinge changes. Rebind only if the
 * same physical anchor still exists. MOVE, MIRROR and changes to the leaf itself
 * must keep following the original block reference. */
export function jambAfterHingeChange(
  doc: CadDocument, before: CadEntity | undefined, after: CadEntity | undefined,
  ref: DimensionAssocRef, point: Point2D,
): DimensionAssocRef {
  if (before?.type !== 'insert' || after?.type !== 'insert' || before.blockName !== after.blockName ||
      !!before.dynamicValues?.flipX === !!after.dynamicValues?.flipX ||
      dist(before.position, after.position) < 1e-6 ||
      before.scaleX !== after.scaleX || before.scaleY !== after.scaleY || before.rotation !== after.rotation ||
      !doc.blocks[after.blockName]?.dynamicParams?.some(p => p.id === 'flip_x' && p.name === 'Flip Hinge Side')) return ref;
  const old = resolveJamb(doc, before, ref);
  if (!old || dist(old, point) > 1e-6) return ref;
  let match = ref;
  jambVisitor(doc, doc.entities, true)(after, (candidate, anchor) => {
    if (dist(candidate, old) < 1e-6) match = anchor;
  });
  return match;
}

type Visit = (point: Point2D, ref: DimensionAssocRef) => void;

/** Index by the insert, so a copied opening follows its own symbol even if the opening id changes.
 * A file with fixed wall lines may offer a link after an edit, but only with both jamb caps present. */
export function jambVisitor(doc: CadDocument, entities: readonly CadEntity[], allowFixed = false) {
  const widths = new Map<string, number>();
  for (const e of entities) {
    if (e.type === 'mline') for (const o of e.openings ?? []) widths.set(o.insertId, e.width);
  }
  let caps: Map<number, LineEntity[]> | undefined;
  function capWidth(at: Point2D, angle: number) {
    if (!caps) {
      caps = new Map();
      for (const e of entities) {
        if (e.type !== 'line') continue;
        const key = Math.floor((e.p1.x + e.p2.x) / 2);
        const bucket = caps.get(key);
        if (bucket) bucket.push(e);
        else caps.set(key, [e]);
      }
    }
    for (let k = Math.floor(at.x)-1; k <= Math.floor(at.x)+1; k++) {
      for (const { p1, p2 } of caps.get(k) ?? []) {
        if (Math.hypot(p1.x+p2.x-2*at.x, p1.y+p2.y-2*at.y) > 1e-4) continue;
        if (Math.abs((p2.x-p1.x)*Math.cos(angle)+(p2.y-p1.y)*Math.sin(angle)) < 1e-4) return dist(p1,p2);
      }
    }
  }
  return (ins: InsertEntity, visit: Visit) => {
    let width = widths.get(ins.id);
    if (!width && !allowFixed) return;
    const block = doc.blocks[ins.blockName];
    if (!block || !ins.scaleY || !ins.scaleX || (!width && !/^(?:DOOR|WINDOW)-/i.test(block.name))) return;
    const cy = block.wallCenterY ?? block.basePoint.y;
    // The jamb rectangles straddle the wall line. Door leaves and swing arcs do not.
    const corners = block.entities.flatMap(e => e.type === 'polyline' && e.closed && e.vertices.length === 4 &&
      e.vertices.some(p => p.y < cy) && e.vertices.some(p => p.y > cy) ? e.vertices : []);
    if (!corners.length) return;
    const world = (p: Point2D) => transformLocalBlockPoint(p, block, ins, doc);
    const xs = new Set(corners.map(p => p.x));
    if (!width) {
      const angle = ins.rotation + (ins.dynamicValues?.extraRotation ?? 0);
      const left = capWidth(world({ x: Math.min(...xs), y: cy }), angle);
      const right = capWidth(world({ x: Math.max(...xs), y: cy }), angle);
      if (!left || !right || Math.abs(left-right) > 1e-4) return;
      width = left;
    }
    const half = width / (2 * Math.abs(ins.scaleY));
    for (const x of xs) {
      const ys = new Set([cy, cy-half, cy+half]);
      for (const p of corners) if (p.x === x) ys.add(p.y);
      for (const y of ys) {
        const jambPoint = { x, y };
        visit(world(jambPoint), { entityId: ins.id, pointRole: 'jamb', jambPoint });
      }
    }
  };
}
