import { createId } from './entityOps';
import { createPathArray, createPolarArray, createRectangularArray, type ArrayCopyItem } from './modifyOps';
import { ucsRotation } from './coords';
import type { Point2D } from '@geom/index';
import type { AssociativeArrayMeta, CadDocument, CadUnit } from './types';

/**
 * What a new array uses when nothing else is given: the Array panel's first values and the defaults of the typed
 * -ARRAY prompts (array-fra-script-01). The spacing follows the drawing units.
 */
export const ARRAY_DEFAULTS = { rows: 3, cols: 4, polarCount: 6, fillDeg: 360, rotateItems: true, pathValue: 8, pathAlign: true } as const;

export function defaultArraySpacing(units: CadUnit | null | undefined): number {
  return units === 'in' || units === 'ft' ? 2 : units === 'm' ? 0.5 : units === 'cm' ? 5 : 50;
}

/** What the Array panel asks for when it makes a new array. */
export type ArrayCreateSpec =
  | { kind: 'rect'; rows: number; cols: number; rowSp: number; colSp: number }
  | { kind: 'polar'; center: Point2D; count: number; fillDeg: number; rotateItems: boolean }
  | { kind: 'path'; pathEntityId: string; mode: 'count' | 'distance'; value: number; align: boolean };

export interface ArrayCreation {
  /** Marks the sources and adds the copies, as one undo step. */
  docPatch: (doc: CadDocument) => CadDocument;
  undoLabel: string;
  logs: string[];
  /**
   * The selection after the array: empty. The sources and copies are not left selected, so the next ARRAY and a click
   * on a new object take only that object. As in other CAD programs, the used selection stays the Previous (P) set
   * (array-centrum-og-markering-01).
   */
  selection: Set<string>;
  copies: number;
}

/**
 * A new associative array from the selected objects. The copies themselves come from createRectangularArray,
 * createPolarArray and createPathArray unchanged. Returns null with a message when the path array has no source or
 * no path curve.
 */
export function buildArrayCreation(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  spec: ArrayCreateSpec,
  arrayId: string = createId('arr'),
  onItem?: (step: ArrayCopyItem) => void,
): ArrayCreation | { error: string } {
  if (spec.kind === 'path') {
    const pathEnt = doc.entities.find((e) => e.id === spec.pathEntityId);
    const srcIds = new Set([...selectedIds].filter((id) => id !== spec.pathEntityId));
    const src = doc.entities.filter((e) => srcIds.has(e.id));
    if (!pathEnt || src.length === 0) return { error: 'ARRAYPATH: Select source object(s) and a valid path curve.' };
    const createdRaw = createPathArray(src, pathEnt, doc, spec.mode, spec.value, spec.align, {}, onItem);
    const meta: AssociativeArrayMeta = {
      arrayId,
      kind: 'path',
      pathEntityId: spec.pathEntityId,
      count: Math.round(createdRaw.length / src.length) + 1,
      rotateItems: spec.align,
      sourceIds: src.map((e) => e.id),
      pathMode: spec.mode,
      ...(spec.mode === 'distance' ? { pathSpacing: spec.value } : {}),
    };
    const created = createdRaw.map((e) => ({ ...e, arrayMeta: meta }));
    return {
      docPatch: (d) => ({ ...d, entities: [...d.entities.map((e) => (srcIds.has(e.id) ? { ...e, arrayMeta: meta } : e)), ...created] }),
      undoLabel: created.length === 1 ? 'Path Array (1 copy)' : `Path Array (${created.length} copies)`,
      logs: [`ARRAYPATH: Created ${created.length} associative copies along ${pathEnt.type.toUpperCase()}.`],
      selection: new Set(),
      copies: created.length,
    };
  }
  const srcIds = new Set(selectedIds);
  const src = doc.entities.filter((e) => srcIds.has(e.id));
  const sourceIds = src.map((e) => e.id);
  if (spec.kind === 'rect') {
    const { rows, cols, rowSp, colSp } = spec;
    // Rows and columns follow the UCS the array is made in, as the copies are drawn in the panel's preview.
    const angle = ucsRotation(doc.ucs);
    const meta: AssociativeArrayMeta = { arrayId, kind: 'rect', rows, cols, rowSpacing: rowSp, colSpacing: colSp, ...(angle !== 0 ? { angle } : {}), sourceIds };
    const created = createRectangularArray(src, rows, cols, rowSp, colSp, angle, onItem).map((e) => ({ ...e, arrayMeta: meta }));
    return {
      docPatch: (d) => ({ ...d, entities: [...d.entities.map((e) => (srcIds.has(e.id) ? { ...e, arrayMeta: meta } : e)), ...created] }),
      undoLabel: `Rectangular Array (${rows}×${cols})`,
      logs: [`ARRAY (Rectangular): Created ${created.length} associative copies (${rows}×${cols}). Edit live with ARRAYEDIT (AE).`],
      selection: new Set(),
      copies: created.length,
    };
  }
  const { center, count, fillDeg, rotateItems } = spec;
  const meta: AssociativeArrayMeta = { arrayId, kind: 'polar', center: { ...center }, count, fillAngleDeg: fillDeg, rotateItems, sourceIds };
  const created = createPolarArray(src, center, count, fillDeg, rotateItems, doc, onItem).map((e) => ({ ...e, arrayMeta: meta }));
  return {
    docPatch: (d) => ({ ...d, entities: [...d.entities.map((e) => (srcIds.has(e.id) ? { ...e, arrayMeta: meta } : e)), ...created] }),
    undoLabel: `Polar Array (${count} items)`,
    logs: [`ARRAY (Polar): Created ${created.length} associative copies (${count} total items over ${fillDeg}°). Edit live with ARRAYEDIT (AE).`],
    selection: new Set(),
    copies: created.length,
  };
}
