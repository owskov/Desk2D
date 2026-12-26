import type { Point2D } from '@geom/index';
import {
  type CadDocument, type CadEntity, type DimensionEntity,
  cloneEntitySetWithRemap, insertFillInDrawOrder, mirrorEntity, rotateEntity, scaleEntity,
} from '@core/index';
import { sheetTranslation } from '@cam/nestSheetCut';
import { healSmartWallOpenings, rerouteConnectedWires } from '@niche/index';

/**
 * MIRROR reverses every arc's CCW winding (`startAngle` ↔ `endAngle`), so non-arcLength dimension refs
 * attached to a mirrored arc's `start` or `end` swap roles to keep tracking the mirrored geometric point.
 * `arcLength` keeps `start`/`end` in CCW order so its sweep stays on the mirrored arc itself.
 */
export function swapMirroredArcDimRefs(dim: DimensionEntity, mirroredArcIds: ReadonlySet<string>): DimensionEntity {
  if (mirroredArcIds.size === 0 || dim.dimType === 'arcLength') return dim;
  const swap = (ref: DimensionEntity['assocRef1']): DimensionEntity['assocRef1'] => {
    if (!ref || !mirroredArcIds.has(ref.entityId)) return ref;
    if (ref.pointRole === 'start') return { ...ref, pointRole: 'end' };
    if (ref.pointRole === 'end') return { ...ref, pointRole: 'start' };
    return ref;
  };
  const r1 = swap(dim.assocRef1);
  const r2 = swap(dim.assocRef2);
  const r3 = swap(dim.assocRef3);
  if (r1 === dim.assocRef1 && r2 === dim.assocRef2 && r3 === dim.assocRef3) return dim;
  return { ...dim, assocRef1: r1, assocRef2: r2, assocRef3: r3 };
}

export type CopyTransform =
  | { action: 'move'; ids: ReadonlySet<string>; dx: number; dy: number }
  | { action: 'rotate'; center: Point2D; radians: number }
  | { action: 'scale'; center: Point2D; factor: number }
  | { action: 'mirror'; p1: Point2D; p2: Point2D };

/** Prepare once so callers can inspect the new IDs and bounds before committing the command. */
export function prepareSelectionCopy(doc: CadDocument, sources: readonly CadEntity[], op: CopyTransform) {
  const transform = op.action === 'move' ? sheetTranslation(doc, op.ids, op.dx, op.dy, true)
    : op.action === 'rotate' ? (e: CadEntity) => rotateEntity(e, op.center, op.radians)
    : op.action === 'scale' ? (e: CadEntity) => scaleEntity(e, op.center, op.factor)
    : (e: CadEntity) => mirrorEntity(e, op.p1, op.p2);
  let copies = cloneEntitySetWithRemap(sources, transform);
  if (op.action === 'mirror') {
    const arcs = new Set(copies.filter(e => e.type === 'arc').map(e => e.id));
    if (arcs.size) copies = copies.map(e => e.type === 'dimension' ? swapMirroredArcDimRefs(e, arcs) : e);
  }
  return {
    copies,
    apply(d: CadDocument): CadDocument {
      let hasFills = false;
      for (const c of copies) {
        if (c.type === 'hatch' || c.type === 'gradient') {
          hasFills = true;
          break;
        }
      }
      let next: CadDocument;
      if (!hasFills) {
        next = { ...d, entities: [...d.entities, ...copies] };
      } else {
        const nonFills: CadEntity[] = [];
        const fills: CadEntity[] = [];
        for (const c of copies) {
          if (c.type === 'hatch' || c.type === 'gradient') fills.push(c);
          else nonFills.push(c);
        }
        next = { ...d, entities: [...d.entities, ...nonFills] };
        for (const fill of fills) {
          next = { ...next, entities: insertFillInDrawOrder(next, fill) };
        }
      }
      return op.action === 'mirror' ? rerouteConnectedWires(healSmartWallOpenings(next).doc).doc : next;
    },
  };
}
