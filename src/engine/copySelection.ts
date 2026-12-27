import { isRail } from '@core/wireRails';
import { mirrorPoint, rotatePoint, TWO_PI, type Point2D } from '@geom/index';
import {
  type ArrayCopyItem,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type ParametricConstraint,
  type UserParameter,
  type WireNet,
  asPlainIsoCopy,
  cloneEntity,
  cloneEntitySetWithRemap,
  createBlankDocument,
  createId,
  hasOverlappingContainerFillInDocument,
  insertFillInDrawOrder,
  mirrorEntity,
  getDesignatorPrefix,
  nextFreeDesignator,
  isAuxiliaryContact,
  relayReferences,
  remapWireNetsForCopy,
  rotateEntity,
  scaleEntity,
  translateEntity,
} from '@core/index';
import { buildArrayCreation, type ArrayCreateSpec, type ArrayCreation } from '@core/arrayCreate';
import { scaleEntityForUnits } from '@core/pasteUnits';
import { sheetTranslation } from '@cam/nestSheetCut';
import { healSmartWallOpenings, rerouteConnectedWires } from '@niche/index';
import {
  evalParamExpr,
  exactValueText,
  exprUsesVariable,
  resolveParameters,
  solveConstraints,
} from '@parametric/index';

const AXIS_SWAP: Partial<Record<ParametricConstraint['kind'], ParametricConstraint['kind']>> = {
  horizontal: 'vertical',
  vertical: 'horizontal',
  horizontalDist: 'verticalDist',
  verticalDist: 'horizontalDist',
};
const SIZE_KINDS = new Set<ParametricConstraint['kind']>(['distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter']);
const HOLD_TOL = 1e-6;
const MINI_DOC_SHELL = createBlankDocument('ConstraintCheck', 'mm');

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

export type CopyAttachmentTransform =
  | { kind: 'translate'; dx: number; dy: number }
  | { kind: 'rotate'; center: Point2D; radians: number; dx?: number; dy?: number }
  | { kind: 'scale'; center: Point2D; factor: number }
  | { kind: 'mirror'; p1: Point2D; p2: Point2D }
  | { kind: 'paste'; unitFactor: number; dx: number; dy: number };

const scaledNum = (value: number, factor: number) => Number((value * factor).toPrecision(12));

/** O(1) residual check for a single constraint on its 1–3 copied entities (never scans the whole document). */
function holdsOnCopies(
  copiesById: ReadonlyMap<string, CadEntity>,
  parameters: readonly UserParameter[],
  c: ParametricConstraint,
): boolean {
  const ents: CadEntity[] = [];
  for (const id of c.entityIds) {
    const e = copiesById.get(id);
    if (!e) return false;
    ents.push(e);
  }
  const miniDoc: CadDocument = {
    ...MINI_DOC_SHELL,
    entities: ents,
    constraints: [c],
    parameters: c.category === 'dimensional' ? (parameters as UserParameter[]) : [],
  };
  return solveConstraints(miniDoc, 0, HOLD_TOL, { skipAssociativeSync: true }).converged;
}

function swapArcPointIndices(copiesById: ReadonlyMap<string, CadEntity>, c: ParametricConstraint): ParametricConstraint | null {
  if (!c.pointIndices?.length) return null;
  let changed = false;
  const pointIndices = c.pointIndices.map((idx, k) => {
    const ent = copiesById.get(c.entityIds[k]);
    if (ent?.type !== 'arc' || (idx !== 0 && idx !== 1)) return idx;
    changed = true;
    return 1 - idx;
  });
  return changed ? { ...c, pointIndices } : null;
}

function scaleDimensionalConstraint(c: ParametricConstraint, factor: number): ParametricConstraint {
  if (c.category !== 'dimensional' || !SIZE_KINDS.has(c.kind) || !Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-12) {
    return c;
  }
  const expr = c.expression?.trim() ?? '';
  const plain = expr !== '' && Number.isFinite(Number(expr));
  const updated: ParametricConstraint = { ...c };
  if (plain) {
    updated.expression = exactValueText(Number(expr) * factor);
  } else if (expr) {
    updated.expression = `(${expr})*${factor}`;
  } else if (c.parameterName) {
    updated.expression = `(${c.parameterName})*${factor}`;
    delete updated.parameterName;
  }
  if (c.targetValue !== undefined && Number.isFinite(c.targetValue)) {
    updated.targetValue = scaledNum(c.targetValue, factor);
  }
  return updated;
}

function mapAnchorPoint(p: Point2D, transform: CopyAttachmentTransform): Point2D {
  switch (transform.kind) {
    case 'translate':
      return { x: p.x + transform.dx, y: p.y + transform.dy };
    case 'rotate': {
      const shifted = transform.dx || transform.dy ? { x: p.x + (transform.dx ?? 0), y: p.y + (transform.dy ?? 0) } : p;
      return rotatePoint(shifted, transform.center, transform.radians);
    }
    case 'scale':
      return {
        x: transform.center.x + (p.x - transform.center.x) * transform.factor,
        y: transform.center.y + (p.y - transform.center.y) * transform.factor,
      };
    case 'mirror':
      return mirrorPoint(p, transform.p1, transform.p2);
    case 'paste':
      return { x: p.x * transform.unitFactor + transform.dx, y: p.y * transform.unitFactor + transform.dy };
  }
}

function collectReferencedParameters(
  constraints: readonly ParametricConstraint[],
  allParameters: readonly UserParameter[] | undefined,
): UserParameter[] {
  if (!constraints.length || !allParameters?.length) return [];
  const byName = new Map(allParameters.map((p) => [p.name, p]));
  const needed = new Set<string>();
  const queue: string[] = [];
  const enqueue = (name: string) => {
    if (!needed.has(name) && byName.has(name)) {
      needed.add(name);
      queue.push(name);
    }
  };
  for (const c of constraints) {
    if (c.parameterName) enqueue(c.parameterName);
    if (c.expression) {
      for (const p of allParameters) {
        if (exprUsesVariable(c.expression, p.name)) enqueue(p.name);
      }
    }
  }
  while (queue.length > 0) {
    const name = queue.pop()!;
    const def = byName.get(name);
    if (!def?.expression) continue;
    for (const p of allParameters) {
      if (exprUsesVariable(def.expression, p.name)) enqueue(p.name);
    }
  }
  return allParameters.filter((p) => needed.has(p.name)).map((p) => ({ ...p }));
}

function constraintUsesAnyParam(c: ParametricConstraint, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false;
  if (c.parameterName && names.has(c.parameterName)) return true;
  if (c.expression) {
    for (const name of names) {
      if (exprUsesVariable(c.expression, name)) return true;
    }
  }
  return false;
}

/**
 * Remap and adapt parametric constraints whose referenced entities (and optional driving sketch
 * dimension) all belong to the copied set. Runs in O(copies + constraints) with O(1) per-rule checks.
 */
export function remapConstraintsForCopy(
  constraints: readonly ParametricConstraint[] | undefined,
  sourceParameters: readonly UserParameter[] | undefined,
  copies: readonly CadEntity[],
  idMap: ReadonlyMap<string, string>,
  transform: CopyAttachmentTransform,
  targetParameters?: readonly UserParameter[],
): { constraints: ParametricConstraint[]; addedParameters: UserParameter[] } {
  if (!constraints?.length || idMap.size === 0) return { constraints: [], addedParameters: [] };

  const eligible: ParametricConstraint[] = [];
  for (const c of constraints) {
    if (!c.entityIds.length) continue;
    let allInside = true;
    for (const id of c.entityIds) {
      if (!idMap.has(id)) {
        allInside = false;
        break;
      }
    }
    if (!allInside) continue;
    if (c.dimensionId && !idMap.has(c.dimensionId)) continue;
    eligible.push(c);
  }
  if (eligible.length === 0) return { constraints: [], addedParameters: [] };

  // Reconcile parameters for cross-tab paste without overwriting conflicting target definitions.
  const addedParameters: UserParameter[] = [];
  const conflictingNames = new Set<string>();
  let srcValues: Record<string, number> | null = null;
  let evalParams: readonly UserParameter[] = targetParameters ?? sourceParameters ?? [];

  if (transform.kind === 'paste' && sourceParameters?.length) {
    const dstParams = targetParameters ?? [];
    const dstByName = new Map(dstParams.map((p) => [p.name, p]));
    const srcRes = resolveParameters(sourceParameters);
    const dstRes = resolveParameters(dstParams);
    srcValues = srcRes.values;
    const needed = collectReferencedParameters(eligible, sourceParameters);
    const candidateAdded: UserParameter[] = [];
    for (const p of needed) {
      if (!dstByName.has(p.name)) {
        candidateAdded.push({ ...p });
      } else {
        const sv = srcRes.values[p.name];
        const dv = dstRes.values[p.name];
        if (!Number.isFinite(sv) || !Number.isFinite(dv) || Math.abs(sv - dv) > 1e-9) {
          conflictingNames.add(p.name);
        }
      }
    }
    if (candidateAdded.length > 0) {
      const trialRes = resolveParameters([...dstParams, ...candidateAdded]);
      for (const p of candidateAdded) {
        const sv = srcRes.values[p.name];
        const tv = trialRes.values[p.name];
        if (!Number.isFinite(sv) || !Number.isFinite(tv) || Math.abs(sv - tv) > 1e-9) {
          conflictingNames.add(p.name);
        } else {
          addedParameters.push(p);
        }
      }
    }
    evalParams = addedParameters.length > 0 ? [...dstParams, ...addedParameters] : dstParams;
  }

  const copiesById = new Map<string, CadEntity>();
  for (const e of copies) copiesById.set(e.id, e);

  const isZeroRotation =
    transform.kind === 'rotate' && Math.abs(((transform.radians % TWO_PI) + TWO_PI) % TWO_PI) < 1e-12;
  const isUnitPaste = transform.kind === 'paste' && Math.abs(transform.unitFactor - 1) < 1e-12;

  const out: ParametricConstraint[] = [];
  for (const c of eligible) {
    let moved: ParametricConstraint = {
      ...c,
      id: createId(),
      entityIds: c.entityIds.map((id) => idMap.get(id)!),
      ...(c.pointIndices ? { pointIndices: [...c.pointIndices] } : {}),
      ...(c.anchorPoints ? { anchorPoints: c.anchorPoints.map((p) => mapAnchorPoint(p, transform)) } : {}),
      ...(c.angleReference ? { angleReference: { ...c.angleReference } } : {}),
      ...(c.dimensionId ? { dimensionId: idMap.get(c.dimensionId)! } : {}),
    };

    if (conflictingNames.size > 0 && constraintUsesAnyParam(moved, conflictingNames)) {
      const evaluated =
        (moved.expression && srcValues ? evalParamExpr(moved.expression, srcValues) : null) ??
        (moved.parameterName && srcValues ? srcValues[moved.parameterName] : null) ??
        moved.targetValue;
      if (evaluated !== null && evaluated !== undefined && Number.isFinite(evaluated)) {
        moved = { ...moved, expression: exactValueText(evaluated), targetValue: evaluated };
        delete moved.parameterName;
      }
    }

    if (transform.kind === 'translate' || isZeroRotation || (isUnitPaste && conflictingNames.size === 0)) {
      out.push(moved);
      continue;
    }

    if (transform.kind === 'scale' || transform.kind === 'paste') {
      const factor = transform.kind === 'scale' ? transform.factor : transform.unitFactor;
      const adapted = scaleDimensionalConstraint(moved, factor);
      if (holdsOnCopies(copiesById, evalParams, adapted)) out.push(adapted);
      continue;
    }

    if (transform.kind === 'rotate') {
      if (holdsOnCopies(copiesById, evalParams, moved)) {
        out.push(moved);
      } else {
        const swap = AXIS_SWAP[moved.kind];
        if (swap) {
          const swapped: ParametricConstraint = { ...moved, kind: swap };
          if (holdsOnCopies(copiesById, evalParams, swapped)) out.push(swapped);
        }
      }
      continue;
    }

    // MIRROR: try remapped, arc-end swapped, 2-line angle reflection, and 45° axis swap.
    const candidates: ParametricConstraint[] = [moved];
    const arcSwapped = swapArcPointIndices(copiesById, moved);
    if (arcSwapped) candidates.push(arcSwapped);
    if (moved.kind === 'angle' && moved.entityIds.length === 2) {
      const ref = moved.angleReference;
      candidates.push({
        ...moved,
        angleReference: { direction: ((ref?.direction ?? 1) * -1) as 1 | -1, offset: ref?.offset ?? 0 },
      });
    }
    const swap = AXIS_SWAP[moved.kind];
    if (swap) {
      candidates.push({ ...moved, kind: swap });
      if (arcSwapped) candidates.push({ ...arcSwapped, kind: swap });
    }
    const kept = candidates.find((cand) => holdsOnCopies(copiesById, evalParams, cand));
    if (kept) out.push(kept);
  }

  return { constraints: out, addedParameters };
}

/** Prepare once so callers can inspect the new IDs and bounds before committing the command. */
/** A rotated, scaled or mirrored copy no longer lies on its nest sheet: drop the stale sheet origin (CAM export). */
function withoutSheetBox<T extends CadEntity>(e: T): T {
  if (!e.nestCopy?.sheetBox) return e;
  const { sheetBox: _drop, ...tag } = e.nestCopy;
  return { ...e, nestCopy: tag };
}

// Allocate once per prefix per COPY. A contact copied with its coil follows the new coil,
// even if the contact was selected first. User-defined tags and unrelated blocks stay untouched.
function numberElectricalCopies(doc: CadDocument, copies: CadEntity[]): void {
  const next = new Map<string, number>();
  const paired = new Map<string, string>();
  const owners = new Set(relayReferences({ entities: copies }).map(tag => tag.toUpperCase()));
  for (const e of copies) {
    if (e.type !== 'insert' || !e.blockName.startsWith('ELEC-')) continue;
    const prefix = getDesignatorPrefix(doc.blocks[e.blockName]);
    const old = e.attributes?.TAG?.trim().toUpperCase();
    if (!prefix || !old || !old.startsWith(prefix) || !/^\d+$/.test(old.slice(prefix.length))) continue;
    if (isAuxiliaryContact(e.blockName) && owners.has(old)) continue;
    const n = next.get(prefix) ?? Number(nextFreeDesignator(doc, prefix).slice(prefix.length));
    const TAG = prefix + n;
    next.set(prefix, n + 1);
    e.attributes = { ...e.attributes, TAG };
    if (owners.has(old)) paired.set(old, TAG);
  }
  if (paired.size) for (const e of copies) {
    if (e.type !== 'insert' || !isAuxiliaryContact(e.blockName)) continue;
    const TAG = paired.get(e.attributes?.TAG?.trim().toUpperCase() ?? '');
    if (TAG) e.attributes = { ...e.attributes, TAG };
  }
}

// Only a complete copy can point at the new rail. Never reconnect a loose copied path by name.
function copyRails(doc: CadDocument, copies: readonly CadEntity[], used = new Set<string>()) {
  const keys = new Map<string, string>();
  if (!copies.some(isRail)) return keys;
  if (!used.size) for (const e of doc.entities) if (isRail(e)) used.add(e.rail.name.toUpperCase());
  for (const e of copies) {
    if (!isRail(e)) continue;
    const key = e.id;
    keys.set(e.rail.key, key);
    let name = e.rail.name;
    for (let i = 2; used.has(name.toUpperCase()); i++) name = e.rail.name.slice(0, 70) + '-' + i;
    used.add(name.toUpperCase());
    e.rail = { key, name };
  }
  return keys;
}

export function prepareSelectionCopy(doc: CadDocument, sources: readonly CadEntity[], op: CopyTransform) {
  const transform =
    op.action === 'move'
      ? sheetTranslation(doc, op.ids, op.dx, op.dy, true)
      : op.action === 'rotate'
        ? (e: CadEntity) => withoutSheetBox(rotateEntity(e, op.center, op.radians))
        : op.action === 'scale'
          ? (e: CadEntity) => withoutSheetBox(scaleEntity(e, op.center, op.factor))
          : (e: CadEntity) => withoutSheetBox(mirrorEntity(e, op.p1, op.p2));
  const idMap = new Map<string, string>();
  let copies = cloneEntitySetWithRemap(sources, transform, undefined, idMap);
  if (op.action === 'move' && copies.some(e => e.type === 'insert' && e.blockName.startsWith('ELEC-'))) {
    numberElectricalCopies(doc, copies);
  }
  if (op.action === 'mirror') {
    const arcs = new Set(copies.filter((e) => e.type === 'arc').map((e) => e.id));
    if (arcs.size) copies = copies.map((e) => (e.type === 'dimension' ? swapMirroredArcDimRefs(e, arcs) : e));
  }

  const attachTransform: CopyAttachmentTransform =
    op.action === 'move'
      ? { kind: 'translate', dx: op.dx, dy: op.dy }
      : op.action === 'rotate'
        ? { kind: 'rotate', center: op.center, radians: op.radians }
        : op.action === 'scale'
          ? { kind: 'scale', center: op.center, factor: op.factor }
          : { kind: 'mirror', p1: op.p1, p2: op.p2 };

  const { constraints: copiedConstraints } = remapConstraintsForCopy(
    doc.constraints,
    doc.parameters,
    copies,
    idMap,
    attachTransform,
  );
  const copiedWireNets = remapWireNetsForCopy(doc.wireNets, idMap, copyRails(doc, copies));

  return {
    copies,
    copiedConstraints,
    copiedWireNets,
    apply(d: CadDocument): CadDocument {
      const copyIds = new Set(copies.map((c) => c.id));
      const fillNeedsDrawOrder = (c: CadEntity): boolean => {
        if (c.type !== 'hatch' && c.type !== 'gradient') return false;
        if (hasOverlappingContainerFillInDocument(d, c)) return true;
        // A copied fill that brings its own associative boundary along in the same selection (and does not land
        // over an XREF/block fill) keeps the source selection's relative order (e.g. DRAWORDER).
        const hasAssocInCopy = Boolean(
          c.associativeIds?.some((id) => id !== null && copyIds.has(id)) ||
          c.associativeLoopGroups?.some((grp) => grp?.some((id) => copyIds.has(id))),
        );
        return !hasAssocInCopy;
      };
      const reorderFills = copies.filter(fillNeedsDrawOrder);
      let entities: CadEntity[];
      if (reorderFills.length === 0) {
        entities = [...d.entities, ...copies];
      } else {
        const reorderSet = new Set(reorderFills.map((c) => c.id));
        let ordered: CadDocument = { ...d, entities: [...d.entities, ...copies.filter((c) => !reorderSet.has(c.id))] };
        for (const fill of reorderFills) {
          ordered = { ...ordered, entities: insertFillInDrawOrder(ordered, fill) };
        }
        entities = ordered.entities;
      }
      const next: CadDocument = {
        ...d,
        entities,
        ...(copiedConstraints.length ? { constraints: [...(d.constraints ?? []), ...copiedConstraints] } : {}),
        ...(copiedWireNets.length ? { wireNets: [...(d.wireNets ?? []), ...copiedWireNets] } : {}),
      };
      if (op.action === 'mirror') {
        const healed = healSmartWallOpenings(next).doc;
        if (!copiedWireNets.length) return healed;
        const movedInserts = new Set<string>();
        for (const net of copiedWireNets) {
          if (net.from.kind !== 'rail') movedInserts.add(net.from.insertId);
          movedInserts.add(net.to.insertId);
        }
        return rerouteConnectedWires(healed, movedInserts).doc;
      }
      return next;
    },
  };
}

/**
 * Associative ARRAY creation (panel and `-ARRAY` / `ARRAYRECT` / `ARRAYPOLAR` / `ARRAYPATH`) that
 * also remaps internal constraints and wire nets for every array copy in the same single undo step.
 */
export function buildArrayCreationWithLinks(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  spec: ArrayCreateSpec,
  arrayId: string = createId('arr'),
): ArrayCreation | { error: string } {
  const srcIds =
    spec.kind === 'path'
      ? new Set([...selectedIds].filter((id) => id !== spec.pathEntityId))
      : new Set(selectedIds);
  // Pre-filter source constraints & wireNets once so large documents stay strictly O(C + W + M * C_sel).
  const srcConstraints = (doc.constraints ?? []).filter(
    (c) =>
      c.entityIds.length > 0 &&
      c.entityIds.every((id) => srcIds.has(id)) &&
      (!c.dimensionId || srcIds.has(c.dimensionId)),
  );
  const srcWireNets = (doc.wireNets ?? []).filter(
    (n) => srcIds.has(n.entityId) && (n.from.kind === 'rail' || srcIds.has(n.from.insertId)) && srcIds.has(n.to.insertId),
  );
  const extraConstraints: ParametricConstraint[] = [];
  const extraWireNets: WireNet[] = [];
  const railNames = new Set<string>();
  const onItem =
    srcConstraints.length > 0 || srcWireNets.length > 0 || doc.entities.some(e => isRail(e) && srcIds.has(e.id))
      ? (step: ArrayCopyItem) => {
          if (srcConstraints.length > 0) {
            const tr: CopyAttachmentTransform =
              step.rotationCenter && step.rotationRad !== undefined
                ? { kind: 'rotate', center: step.rotationCenter, radians: step.rotationRad, dx: step.dx, dy: step.dy }
                : { kind: 'translate', dx: step.dx, dy: step.dy };
            extraConstraints.push(
              ...remapConstraintsForCopy(srcConstraints, doc.parameters, step.copies, step.idMap, tr).constraints,
            );
          }
          const railKeys = copyRails(doc, step.copies, railNames);
          if (srcWireNets.length > 0) {
            extraWireNets.push(...remapWireNetsForCopy(srcWireNets, step.idMap, railKeys));
          }
        }
      : undefined;

  const built = buildArrayCreation(doc, selectedIds, spec, arrayId, onItem);
  if ('error' in built || (extraConstraints.length === 0 && extraWireNets.length === 0)) return built;
  const basePatch = built.docPatch;
  return {
    ...built,
    docPatch: (d: CadDocument) => {
      const next = basePatch(d);
      return {
        ...next,
        ...(extraConstraints.length ? { constraints: [...(next.constraints ?? []), ...extraConstraints] } : {}),
        ...(extraWireNets.length ? { wireNets: [...(next.wireNets ?? []), ...extraWireNets] } : {}),
      };
    },
  };
}

export interface ClipboardLinks {
  constraints: ParametricConstraint[];
  wireNets: WireNet[];
  parameters: UserParameter[];
}

/** Collect internal constraints, referenced parameters, and wire nets for COPYCLIP / CUTCLIP. */
export function collectClipboardLinks(doc: CadDocument, selection: readonly CadEntity[]): ClipboardLinks {
  if (selection.length === 0) return { constraints: [], wireNets: [], parameters: [] };
  const ids = new Set(selection.map((e) => e.id));
  const constraints: ParametricConstraint[] = [];
  for (const c of doc.constraints ?? []) {
    if (
      c.entityIds.length > 0 &&
      c.entityIds.every((id) => ids.has(id)) &&
      (!c.dimensionId || ids.has(c.dimensionId))
    ) {
      constraints.push({
        ...c,
        entityIds: [...c.entityIds],
        ...(c.pointIndices ? { pointIndices: [...c.pointIndices] } : {}),
        ...(c.anchorPoints ? { anchorPoints: c.anchorPoints.map((p) => ({ x: p.x, y: p.y })) } : {}),
        ...(c.angleReference ? { angleReference: { ...c.angleReference } } : {}),
      });
    }
  }
  const keys = new Set(selection.filter(isRail).map(e => e.rail.key));
  const wireNets: WireNet[] = [];
  for (const net of doc.wireNets ?? []) {
    if (ids.has(net.entityId) && (net.from.kind === 'rail' ? keys.has(net.from.railKey) : ids.has(net.from.insertId)) && ids.has(net.to.insertId)) {
      wireNets.push({
        ...net,
        from: { ...net.from },
        to: { ...net.to },
        labelEntityId: net.labelEntityId && ids.has(net.labelEntityId) ? net.labelEntityId : undefined,
      });
    }
  }
  const parameters = collectReferencedParameters(constraints, doc.parameters);
  return { constraints, wireNets, parameters };
}

/** Remap clipboard constraints, parameters, and wire nets for PASTECLIP / PASTEORIG in same or another tab. */
export function remapClipboardAttachments(
  targetDoc: CadDocument,
  clip: Partial<ClipboardLinks>,
  pastedEntities: readonly CadEntity[],
  idMap: ReadonlyMap<string, string>,
  unitFactor: number,
  dx: number,
  dy: number,
): { constraints: ParametricConstraint[]; wireNets: WireNet[]; addedParameters: UserParameter[] } {
  const { constraints, addedParameters } = remapConstraintsForCopy(
    clip.constraints,
    clip.parameters,
    pastedEntities,
    idMap,
    { kind: 'paste', unitFactor, dx, dy },
    targetDoc.parameters,
  );
  const wireNets = remapWireNetsForCopy(clip.wireNets, idMap, copyRails(targetDoc, pastedEntities));
  return { constraints, wireNets, addedParameters };
}

/** Full clipboard paste helper (unit scale + entity clone/remap + attachments), matching App.tsx pasteClipboardPayload. */
export function pasteCopiedLinks(
  _srcDoc: CadDocument,
  targetDoc: CadDocument,
  copiedEntities: readonly CadEntity[],
  clip: Partial<ClipboardLinks>,
  unitFactor: number,
  dx: number,
  dy: number,
): { entities: CadEntity[]; constraints: ParametricConstraint[]; wireNets: WireNet[]; parameters: UserParameter[] } {
  const scaled = unitFactor === 1 ? copiedEntities : copiedEntities.map((e) => scaleEntityForUnits(e, unitFactor));
  const idMap = new Map<string, string>();
  const entities = cloneEntitySetWithRemap(scaled, (e) => asPlainIsoCopy(translateEntity(cloneEntity(e, false), dx, dy)), undefined, idMap);
  const { constraints, wireNets, addedParameters } = remapClipboardAttachments(
    targetDoc,
    clip,
    entities,
    idMap,
    unitFactor,
    dx,
    dy,
  );
  return {
    entities,
    constraints,
    wireNets,
    parameters: addedParameters.length ? [...(targetDoc.parameters ?? []), ...addedParameters] : [...(targetDoc.parameters ?? [])],
  };
}
