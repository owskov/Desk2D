import {
  add,
  bboxUnion,
  closestPointOnArc,
  dist,
  distPointToSegment,
  isBBoxValid,
  polarPoint,
  sub,
  type BBox,
  type CurvePrimitive,
  type Point2D,
} from '@geom/index';
import type { CadDocument, CadEntity, CircleEntity, DimensionEntity } from './types';
import { getLayer, isEntityLocked } from './colors';
import { LOST_DIMENSION_VALUE } from './dimensionLostValue';
import {
  computeDimensionGeometry,
  entityBBox,
  entityToPrimitives,
  makeBaseProps,
  resolveDimStyle,
  resolveInsertEntities,
} from './entityOps';
import { isCenterGeometry } from './partCenters';
import { inspectHoles, recogniseRoundFeatures } from './partReferences';
import { calloutCount } from './partDimensions';
import { TEXT_CHAR_WIDTH } from './textMetrics';

/** Event emitted when a Desk2D-managed hole callout loses a resized/moved hole or sees a new unmeasured hole size in the same part. */
export interface HoleCountNotice {
  kind: 'resized' | 'movedOut' | 'newSize';
  /** Entity IDs of circles that now have no diameter/radius dimension of their own. */
  holeIds: string[];
  /** Representative diameter of the undimensioned hole(s). */
  diameter: number;
  /** Previous diameter of the callout the hole(s) left (when resized or movedOut). */
  previousDiameter?: number;
  /** Layer and style inherited from the source callout so 1-click remediation matches. */
  layer: string;
  styleName?: string;
  partIds?: string[];
}

export interface HoleCountMismatch {
  /** Dimension entity IDs involved in this mismatched group (top-level model entities). */
  dimensionIds: string[];
  /** Block-carried callouts involved (read-only; cannot be auto-fixed in model space). */
  fromBlocks: boolean;
  /** Count declared by the callout(s), or 0 when a callout shows lost value ("Ø?"). */
  declared: number;
  /** Actual number of matching holes found in the part / drawing. */
  actual: number;
  /** Diameter in drawing units. */
  diameter: number;
  /** True when `applyHoleCountFixes` can safely update this single top-level unlocked callout. */
  fixable: boolean;
}

type ArcPrim = Extract<CurvePrimitive, { kind: 'arc' }>;
type OutlineEdge = { a: Point2D; b: Point2D; arc?: ArcPrim };

const GEOMETRY_TYPES = new Set<string>(['line', 'polyline', 'rect', 'circle', 'arc', 'ellipse', 'spline', 'region', 'insert']);

function isLayerVisiblePrintable(doc: CadDocument, layerName: string): boolean {
  const layer = getLayer(doc, layerName);
  return !layer || (layer.visible && !layer.frozen && layer.printable !== false);
}

function isVisiblePrintableCircle(e: CadEntity, doc: CadDocument): e is CircleEntity {
  return e.type === 'circle' && e.radius > 1e-9 && e.visible !== false && isLayerVisiblePrintable(doc, e.layer);
}

function isDiameterOrRadiusOnCircle(d: DimensionEntity, hole: { center: Point2D; radius: number }, tol: number): boolean {
  if (d.dimType !== 'diameter' && d.dimType !== 'radius') return false;
  const span = dist(d.p1, d.p2);
  if (dist(d.p1, hole.center) <= tol && Math.abs(span - hole.radius) <= tol) return true;
  if (d.dimType === 'radius') return false;
  const mid = { x: (d.p1.x + d.p2.x) / 2, y: (d.p1.y + d.p2.y) / 2 };
  return dist(mid, hole.center) <= tol && Math.abs(span - hole.radius * 2) <= tol;
}

/**
 * Extract straight/arc boundary edges of `partEnts` and check whether they form a closed outline.
 * Endpoints are bucketed on a tolerance grid so slightly rounded corners still register as closed.
 */
function compileOutline(
  partEnts: readonly CadEntity[],
  doc: CadDocument,
): { box: BBox | null; edges: OutlineEdge[]; closed: boolean; circularBlank?: CircleEntity } {
  if (partEnts.length === 1 && partEnts[0].type === 'circle' && partEnts[0].radius > 1e-9) {
    const c = partEnts[0];
    return {
      box: { minX: c.center.x - c.radius, minY: c.center.y - c.radius, maxX: c.center.x + c.radius, maxY: c.center.y + c.radius },
      edges: [],
      closed: true,
      circularBlank: c,
    };
  }
  let box: BBox | null = null;
  const edges: OutlineEdge[] = [];
  for (const e of partEnts) {
    const b = entityBBox(e, doc);
    if (isBBoxValid(b)) box = box ? bboxUnion(box, b) : { ...b };
    if (e.type === 'region') {
      for (const loop of e.loops) {
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i];
          const next = loop[(i + 1) % loop.length];
          if (dist(a, next) > 1e-9) edges.push({ a, b: next });
        }
      }
      continue;
    }
    for (const prim of entityToPrimitives(e, doc)) {
      if (prim.kind === 'segment') {
        if (dist(prim.p1, prim.p2) > 1e-9) edges.push({ a: prim.p1, b: prim.p2 });
      } else if (prim.kind === 'arc') {
        const a = polarPoint(prim.center, prim.radius, prim.startAngle);
        const b = polarPoint(prim.center, prim.radius, prim.endAngle);
        edges.push({ a, b, arc: prim });
      }
    }
  }
  if (!box || edges.length === 0) return { box, edges, closed: false };
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1);
  const joinTol = Math.max(1e-3, size * 1e-4);
  // Every vertex of a closed contour has degree >= 2 (within joinTol).
  const pts: Array<{ p: Point2D; deg: number }> = [];
  const touch = (p: Point2D) => {
    for (const entry of pts) {
      if (dist(entry.p, p) <= joinTol) {
        entry.deg++;
        return;
      }
    }
    pts.push({ p, deg: 1 });
  };
  for (const edge of edges) {
    touch(edge.a);
    touch(edge.b);
  }
  const closed = pts.length >= 2 && pts.every((v) => v.deg >= 2);
  return { box, edges, closed };
}

/** Odd-even containment test (matching partReferences.ts) with radius clearance against outline edges. */
function holeInsideCompiledOutline(
  outline: ReturnType<typeof compileOutline>,
  hole: { center: Point2D; radius: number },
  tol: number,
): boolean {
  if (outline.circularBlank) {
    return dist(hole.center, outline.circularBlank.center) + hole.radius < outline.circularBlank.radius - tol;
  }
  const { box, edges, closed } = outline;
  if (!box) return true;
  if (
    hole.center.x - hole.radius < box.minX - tol ||
    hole.center.x + hole.radius > box.maxX + tol ||
    hole.center.y - hole.radius < box.minY - tol ||
    hole.center.y + hole.radius > box.maxY + tol
  ) {
    return false;
  }
  if (!closed || edges.length === 0) return true;
  const p = hole.center;
  let inside = false;
  for (const { a, b, arc } of edges) {
    const distance = arc ? closestPointOnArc(p, arc).dist : distPointToSegment(p, a, b);
    if (distance <= hole.radius - tol) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
    const left = cross === 0 ? (dy === 0 ? dx > 0 : dy < 0) : cross > 0;
    if ((a.y > p.y) !== (b.y > p.y) && left === (dy > 0)) inside = !inside;
    if (arc && left === Boolean(arc.clockwise) && dist(p, arc.center) < arc.radius) inside = !inside;
  }
  return inside;
}

const sameIdList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  a === b || (Boolean(a && b) && a!.length === b!.length && a!.every((v, i) => v === b![i]));

function hasHoleCountRef(e: CadEntity): e is DimensionEntity {
  return e.type === 'dimension' && Boolean(e.holeCountRefs?.length);
}

/**
 * Synchronize Desk2D-managed hole-count dimensions (`holeCountRefs`) within one entity scope
 * (model space, one block definition, or one layout).
 *
 * Performance invariant (Requirement 6):
 * - Zero allocations when no hole-count dimension exists in `scope`.
 * - Reference-equality fast exit when `prevScope` is provided and no watched hole, part outline,
 *   hole-count dimension, or circle changed in this edit.
 */
export function syncHoleCountScope(
  scope: CadEntity[],
  prevScope: readonly CadEntity[] | undefined,
  doc: CadDocument,
  onNotice?: (notice: HoleCountNotice) => void,
): CadEntity[] {
  let hasAny = false;
  for (let i = 0; i < scope.length; i++) {
    if (hasHoleCountRef(scope[i])) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return scope;
  if (prevScope === scope) return scope;

  // Build prev lookup only once and check if anything relevant actually changed.
  const byId = new Map<string, CadEntity>();
  for (let i = 0; i < scope.length; i++) byId.set(scope[i].id, scope[i]);

  let prevById: Map<string, CadEntity> | undefined;
  if (prevScope) {
    prevById = new Map<string, CadEntity>();
    for (let i = 0; i < prevScope.length; i++) prevById.set(prevScope[i].id, prevScope[i]);

    // Fast change check: did any circle, watched hole/part, or hole-count dim change?
    let relevantChange = false;
    for (let i = 0; i < scope.length && !relevantChange; i++) {
      const e = scope[i];
      const prev = prevById.get(e.id);
      if (e.type === 'circle' && prev !== e) {
        relevantChange = true;
      } else if (hasHoleCountRef(e)) {
        if (prev !== e) {
          relevantChange = true;
          break;
        }
        for (const hid of e.holeCountRefs!) {
          const cur = byId.get(hid);
          if (!cur || prevById.get(hid) !== cur) {
            relevantChange = true;
            break;
          }
        }
        if (!relevantChange && e.holePartIds) {
          for (const pid of e.holePartIds) {
            const cur = byId.get(pid);
            if (prevById.get(pid) !== cur) {
              relevantChange = true;
              break;
            }
          }
        }
      }
    }
    if (!relevantChange) {
      // Also detect deleted circles that might not have been in scope anymore.
      for (let i = 0; i < prevScope.length; i++) {
        const pe = prevScope[i];
        if (pe.type === 'circle' && !byId.has(pe.id)) {
          relevantChange = true;
          break;
        }
      }
    }
    if (!relevantChange) return scope;
  }

  interface ManagedState {
    index: number;
    dim: DimensionEntity;
    prevDia: number;
    diaTol: number;
    outline: ReturnType<typeof compileOutline> | null;
    partIdSet: Set<string>;
    kept: CircleEntity[];
    lostAll: boolean;
  }

  let next: CadEntity[] | null = null;
  const setAt = (index: number, entity: CadEntity) => {
    if (!next) next = scope.slice();
    next[index] = entity;
  };

  const managed: ManagedState[] = [];
  const outlineCache = new Map<string, ReturnType<typeof compileOutline>>();
  const getOutline = (partIds: readonly string[]): ReturnType<typeof compileOutline> | null => {
    const surviving = partIds.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
    if (surviving.length === 0) return null;
    const key = surviving.map((e) => e.id).join('\u0001');
    let cached = outlineCache.get(key);
    if (!cached) {
      cached = compileOutline(surviving, doc);
      outlineCache.set(key, cached);
    }
    return cached;
  };

  interface DroppedHole {
    kind: 'resized' | 'movedOut';
    circle: CircleEntity;
    sourceDim: DimensionEntity;
    previousDiameter: number;
  }
  const droppedHoles: DroppedHole[] = [];

  // Pass 1: Evaluate tracked holes for every managed dimension.
  for (let i = 0; i < scope.length; i++) {
    const ent = scope[i];
    if (!hasHoleCountRef(ent)) continue;
    if (isEntityLocked(ent, doc)) continue;

    const prevEnt = prevById?.get(ent.id);
    // Requirement 3: If the user edited textOverride manually, drop Desk2D count ownership and leave text untouched.
    if (
      ent.dimType !== 'diameter' ||
      (prevEnt && prevEnt.type === 'dimension' && prevEnt.textOverride !== ent.textOverride)
    ) {
      const { holeCountRefs: _r, holePartIds: _p, ...plain } = ent;
      void _r;
      void _p;
      setAt(i, plain as DimensionEntity);
      continue;
    }

    const prevDim = prevEnt && prevEnt.type === 'dimension' ? prevEnt : ent;
    const prevDia = Math.max(2 * dist(prevDim.p1, prevDim.p2), 1e-6);
    const diaTol = Math.max(1e-4, prevDia * 1e-5);
    const partIds = ent.holePartIds ?? [];
    const outline = partIds.length > 0 ? getOutline(partIds) : null;
    const partIdSet = new Set(partIds);
    const outlineTol = Math.max(1e-4, prevDia * 1e-4);

    const seenIds = new Set<string>();
    const inPart: CircleEntity[] = [];
    for (const hid of ent.holeCountRefs!) {
      if (seenIds.has(hid)) continue;
      seenIds.add(hid);
      const cand = byId.get(hid);
      if (!cand || !isVisiblePrintableCircle(cand, doc)) continue;
      if (outline && !holeInsideCompiledOutline(outline, cand, outlineTol)) {
        droppedHoles.push({ kind: 'movedOut', circle: cand, sourceDim: ent, previousDiameter: prevDia });
        continue;
      }
      inPart.push(cand);
    }

    // Cluster surviving in-part holes by diameter.
    const clusters: CircleEntity[][] = [];
    for (const h of inPart) {
      const d = 2 * h.radius;
      const hit = clusters.find((cl) => Math.abs(2 * cl[0].radius - d) <= Math.max(1e-4, Math.max(d, 2 * cl[0].radius) * 1e-5));
      if (hit) hit.push(h);
      else clusters.push([h]);
    }

    let kept: CircleEntity[] = [];
    if (clusters.length === 1) {
      kept = clusters[0];
    } else if (clusters.length > 1) {
      // Keep the cluster still matching the original callout diameter; fall back to anchor cluster, then largest.
      const matchingPrev = clusters.find((cl) => Math.abs(2 * cl[0].radius - prevDia) <= diaTol);
      const anchorId = ent.assocRef1?.entityId;
      const withAnchor = anchorId ? clusters.find((cl) => cl.some((h) => h.id === anchorId)) : undefined;
      const chosen = matchingPrev ?? withAnchor ?? [...clusters].sort((a, b) => b.length - a.length)[0];
      kept = chosen;
      for (const cl of clusters) {
        if (cl === chosen) continue;
        for (const h of cl) {
          droppedHoles.push({ kind: 'resized', circle: h, sourceDim: ent, previousDiameter: prevDia });
        }
      }
    }

    managed.push({
      index: i,
      dim: ent,
      prevDia,
      diaTol,
      outline,
      partIdSet,
      kept,
      lostAll: kept.length === 0,
    });
  }

  // Pass 2: Safe auto-adoption of new/edited identical holes inside the SAME closed part (only during active edits).
  const adoptedIds = new Set<string>();
  const newSizeCandidates: Array<{ circle: CircleEntity; sourceDim: DimensionEntity; partIds: string[] }> = [];

  if (prevById && managed.some((m) => !m.lostAll && m.outline?.closed)) {
    const alreadyTracked = new Set<string>();
    for (const m of managed) {
      for (const h of m.kept) alreadyTracked.add(h.id);
    }
    const allDims = scope.filter((e): e is DimensionEntity => e.type === 'dimension' && e.visible !== false);
    const hasOwnDim = (c: CircleEntity) =>
      allDims.some((d) => isDiameterOrRadiusOnCircle(d, c, Math.max(1e-3, c.radius * 1e-3)));

    const resizedSet = new Set(droppedHoles.filter((d) => d.kind === 'resized').map((d) => d.circle.id));
    for (let i = 0; i < scope.length; i++) {
      const c = scope[i];
      if (!isVisiblePrintableCircle(c, doc) || isCenterGeometry(c, doc)) continue;
      if (alreadyTracked.has(c.id)) continue;
      const isNew = !prevById.has(c.id);
      const isModified = !isNew && prevById.get(c.id) !== c;
      if (!isNew && !isModified && !resizedSet.has(c.id)) continue;
      if (hasOwnDim(c)) continue;

      const cDia = 2 * c.radius;
      const outlineTol = Math.max(1e-4, cDia * 1e-4);
      const matchingDims: ManagedState[] = [];
      let enclosingPartDim: ManagedState | null = null;

      for (const m of managed) {
        if (m.lostAll || !m.outline?.closed) continue;
        if (m.partIdSet.has(c.id)) continue;
        if (!holeInsideCompiledOutline(m.outline, c, outlineTol)) continue;
        // Skip duplicate / overlapping circles touching or coinciding with an already-counted hole.
        const overlapsExisting = m.kept.some((h) => dist(h.center, c.center) <= h.radius + c.radius + outlineTol);
        if (overlapsExisting) continue;
        if (!enclosingPartDim) enclosingPartDim = m;
        const keptDia = 2 * m.kept[0].radius;
        if (Math.abs(cDia - keptDia) <= Math.max(1e-4, Math.max(cDia, keptDia) * 1e-5)) {
          matchingDims.push(m);
        }
      }

      if (matchingDims.length === 1) {
        matchingDims[0].kept.push(c);
        alreadyTracked.add(c.id);
        adoptedIds.add(c.id);
      } else if (isNew && matchingDims.length === 0 && enclosingPartDim) {
        // Brand-new hole of a different diameter inside an already-dimensioned closed part:
        // notify with 1-click option so no hole stands undimensioned silently.
        newSizeCandidates.push({
          circle: c,
          sourceDim: enclosingPartDim.dim,
          partIds: [...enclosingPartDim.partIdSet],
        });
      }
    }
  }

  // Pass 3: Apply updates to each managed dimension.
  for (const m of managed) {
    const dim = m.dim;
    if (m.lostAll) {
      const { assocRef1: _r1, assocRef2: _r2, assocRef3: _r3, holeCountRefs: _hc, holePartIds: _hp, ...plain } = dim;
      void _r1; void _r2; void _r3; void _hc; void _hp;
      setAt(m.index, { ...(plain as DimensionEntity), textOverride: LOST_DIMENSION_VALUE.diameter });
      continue;
    }

    const finalHoles = m.kept;
    const nextRefs = finalHoles.map((h) => h.id);
    const nextTextOverride = finalHoles.length > 1 ? `${finalHoles.length}x <>` : undefined;
    const currentAnchorId = dim.assocRef1?.entityId;
    const anchorStillKept = currentAnchorId ? finalHoles.find((h) => h.id === currentAnchorId) : undefined;

    let updated: DimensionEntity = dim;
    let changed = false;

    if (!anchorStillKept) {
      // Re-anchor cleanly onto the top-right-most surviving hole.
      const newAnchor = [...finalHoles].sort(
        (a, b) => b.center.x + b.center.y - (a.center.x + a.center.y),
      )[0];
      const delta = sub(newAnchor.center, dim.p1);
      const rimAng = dim.assocRef2?.angle ?? Math.PI / 4;
      updated = {
        ...updated,
        p1: { ...newAnchor.center },
        p2: polarPoint(newAnchor.center, newAnchor.radius, rimAng),
        textPos: add(dim.textPos, delta),
        ...(dim.userTextPos ? { userTextPos: add(dim.userTextPos, delta) } : {}),
        assocRef1: { entityId: newAnchor.id, pointRole: 'center' },
        assocRef2: { entityId: newAnchor.id, pointRole: 'rim', angle: rimAng },
      };
      changed = true;
    }

    if (updated.textOverride !== nextTextOverride) {
      if (nextTextOverride === undefined) {
        const { textOverride: _drop, ...rest } = updated;
        void _drop;
        updated = rest as DimensionEntity;
      } else {
        updated = { ...updated, textOverride: nextTextOverride };
      }
      changed = true;
    }

    if (!sameIdList(updated.holeCountRefs, nextRefs)) {
      updated = { ...updated, holeCountRefs: nextRefs };
      changed = true;
    }

    if (changed) setAt(m.index, updated);
  }

  // Pass 4: Emit structured notices for holes left without a diameter dimension (Requirement 2).
  if (onNotice && (droppedHoles.length > 0 || newSizeCandidates.length > 0)) {
    const finalScope = next ?? scope;
    const finalDims = finalScope.filter((e): e is DimensionEntity => e.type === 'dimension' && e.visible !== false);
    const coveredByDim = (c: CircleEntity) =>
      finalDims.some((d) => isDiameterOrRadiusOnCircle(d, c, Math.max(1e-3, c.radius * 1e-3)));

    type Bucket = {
      kind: HoleCountNotice['kind'];
      holeIds: string[];
      diameter: number;
      previousDiameter?: number;
      layer: string;
      styleName?: string;
      partIds?: string[];
    };
    const buckets: Bucket[] = [];
    const addToBucket = (
      kind: HoleCountNotice['kind'],
      circle: CircleEntity,
      sourceDim: DimensionEntity,
      previousDiameter?: number,
      partIds?: string[],
    ) => {
      if (adoptedIds.has(circle.id) || coveredByDim(circle)) return;
      const dia = Number((2 * circle.radius).toFixed(6));
      const existing = buckets.find(
        (b) => b.kind === kind && Math.abs(b.diameter - dia) <= Math.max(1e-4, dia * 1e-5),
      );
      if (existing) {
        if (!existing.holeIds.includes(circle.id)) existing.holeIds.push(circle.id);
      } else {
        buckets.push({
          kind,
          holeIds: [circle.id],
          diameter: dia,
          previousDiameter,
          layer: sourceDim.layer,
          styleName: sourceDim.styleName,
          partIds: kind === 'movedOut' ? undefined : partIds,
        });
      }
    };

    for (const d of droppedHoles) {
      addToBucket(d.kind, d.circle, d.sourceDim, d.previousDiameter, d.sourceDim.holePartIds);
    }
    for (const n of newSizeCandidates) {
      addToBucket('newSize', n.circle, n.sourceDim, undefined, n.partIds);
    }
    for (const b of buckets) onNotice(b);
  }

  return next ?? scope;
}

/**
 * One-click remediation for a `HoleCountNotice`: creates associative diameter dimension(s)
 * on the undimensioned hole(s) with collision-free external label placement.
 */
export function createHoleCalloutDimensions(
  doc: CadDocument,
  notice: HoleCountNotice,
): { doc: CadDocument; addedIds: string[] } {
  const wanted = new Set(notice.holeIds);
  const existingDims = doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension' && e.visible !== false);
  const holes = doc.entities.filter(
    (e): e is CircleEntity =>
      wanted.has(e.id) &&
      isVisiblePrintableCircle(e, doc) &&
      !existingDims.some((d) => isDiameterOrRadiusOnCircle(d, e, Math.max(1e-3, e.radius * 1e-3))),
  );
  if (holes.length === 0) return { doc, addedIds: [] };

  // Group by diameter so 2+ holes resized to the same new size get one "2x Ø..." callout.
  const groups: CircleEntity[][] = [];
  for (const h of holes) {
    const d = 2 * h.radius;
    const hit = groups.find((g) => Math.abs(2 * g[0].radius - d) <= Math.max(1e-4, d * 1e-5));
    if (hit) hit.push(h);
    else groups.push([h]);
  }

  const partEnts = (notice.partIds ?? [])
    .map((id) => doc.entities.find((e) => e.id === id))
    .filter((e): e is CadEntity => Boolean(e));
  let partBox: BBox | null = null;
  for (const e of partEnts) {
    const b = entityBBox(e, doc);
    if (isBBoxValid(b)) partBox = partBox ? bboxUnion(partBox, b) : { ...b };
  }

  const placed: BBox[] = [];
  for (const e of doc.entities) {
    if (e.visible === false || GEOMETRY_TYPES.has(e.type)) continue;
    const b = entityBBox(e, doc);
    if (isBBoxValid(b)) placed.push(b);
  }

  const layer = doc.layers.some((l) => l.name === notice.layer && l.visible && !l.frozen && !l.locked)
    ? notice.layer
    : doc.currentLayer;

  const created: DimensionEntity[] = [];
  const diag = Math.SQRT1_2;

  for (const group of groups) {
    const anchor = [...group].sort(
      (a, b) => b.center.x + b.center.y - (a.center.x + a.center.y),
    )[0];
    const proto: DimensionEntity = {
      ...makeBaseProps(doc),
      layer,
      ...(notice.styleName ? { styleName: notice.styleName } : {}),
      type: 'dimension',
      dimType: 'diameter',
      diameterLeader: true,
      p1: { ...anchor.center },
      p2: { x: anchor.center.x + anchor.radius * diag, y: anchor.center.y + anchor.radius * diag },
      textPos: { x: anchor.center.x + anchor.radius * 2, y: anchor.center.y + anchor.radius * 2 },
      assocRef1: { entityId: anchor.id, pointRole: 'center' },
      assocRef2: { entityId: anchor.id, pointRole: 'rim', angle: Math.PI / 4 },
      holeCountRefs: group.map((h) => h.id),
      ...(notice.partIds?.length ? { holePartIds: [...notice.partIds] } : {}),
      ...(group.length > 1 ? { textOverride: `${group.length}x <>` } : {}),
    };
    const ds = resolveDimStyle(proto, doc);
    const textHeight = Math.max(ds.textHeight * (ds.scale > 0 ? ds.scale : 1), 1e-3);
    const gap = textHeight * 4;
    const labelStr = computeDimensionGeometry(proto, doc).label;
    const labelW = Math.max(labelStr.length, 4) * textHeight * TEXT_CHAR_WIDTH;

    let reach = anchor.radius + gap * 0.75;
    if (partBox) {
      const toTop = partBox.maxY - anchor.center.y;
      if (toTop >= 0 && toTop < anchor.radius + textHeight * 5) {
        reach = Math.max(reach, (toTop + textHeight * 1.2) / diag);
      }
    }
    const boxAt = (r: number, sx: number, sy: number): BBox => {
      const x = anchor.center.x + r * sx;
      const y = anchor.center.y + r * sy;
      return {
        minX: x - textHeight * 0.5,
        minY: y - textHeight,
        maxX: x + labelW + textHeight * 0.5,
        maxY: y + textHeight * 2,
      };
    };
    const collides = (b: BBox) =>
      placed.some((o) => b.minX < o.maxX && b.maxX > o.minX && b.minY < o.maxY && b.maxY > o.minY);

    let chosenDir: [number, number] = [diag, diag];
    let chosenReach = reach;
    const dirs: Array<[number, number]> = [
      [diag, diag],
      [-diag, diag],
      [diag, -diag],
      [-diag, -diag],
    ];
    outer: for (let tries = 0; tries < 6; tries++) {
      const r = reach + tries * textHeight * 2.5;
      for (const [sx, sy] of dirs) {
        if (!collides(boxAt(r, sx, sy))) {
          chosenDir = [sx, sy];
          chosenReach = r;
          break outer;
        }
      }
    }
    placed.push(boxAt(chosenReach, chosenDir[0], chosenDir[1]));
    const ang = Math.atan2(chosenDir[1], chosenDir[0]);
    proto.p2 = polarPoint(anchor.center, anchor.radius, ang);
    proto.assocRef2 = { entityId: anchor.id, pointRole: 'rim', angle: ang };
    proto.textPos = {
      x: anchor.center.x + chosenReach * chosenDir[0],
      y: anchor.center.y + chosenReach * chosenDir[1],
    };
    created.push(proto);
  }

  return {
    doc: { ...doc, entities: [...doc.entities, ...created] },
    addedIds: created.map((d) => d.id),
  };
}

// ---------------------------------------------------------------------------------------------
// Pre-Export Check (Requirement 3): detect clear hole-count mismatches without silent edits
// ---------------------------------------------------------------------------------------------

const EXPLICIT_COUNT_TIMES = /(?:^|[\s([,;:])(\d{1,4})\s*[x×](?!\s*\d)/i;
const EXPLICIT_COUNT_WORD = /(?:^|[\s([,;:])(\d{1,4})\s*(?:holes?|places?|plcs?|pl|off|nos|pcs|pos|huller|hul|stk)(?![a-zæøå])/i;
const EXPLICIT_COUNT_DASH = /^\s*\(?\s*(\d{1,4})\s*[-–]\s*(?=<>|[⌀Øø]|%%c)/i;

/** Returns the explicit multiplier written in a dimension's textOverride ("2x <>" -> 2), or null if no explicit count is stated. */
export function explicitCalloutCount(textOverride: string | undefined): number | null {
  if (!textOverride || !textOverride.trim()) return null;
  const parsed = calloutCount(textOverride);
  if (parsed === null) return null;
  if (parsed >= 2) return parsed;
  // Also catch an explicit "1x <>" or "1 HOLE".
  const clean = textOverride
    .replace(/\\[ACcFfHQSTWp][^;\\{}]*;/g, ' ')
    .replace(/\\[A-Za-z~]/g, ' ')
    .replace(/[{}]/g, ' ');
  const m = EXPLICIT_COUNT_TIMES.exec(clean) ?? EXPLICIT_COUNT_WORD.exec(clean) ?? EXPLICIT_COUNT_DASH.exec(clean);
  return m ? Number(m[1]) : null;
}

interface ClosedPartCandidate {
  id: string;
  outline: ReturnType<typeof compileOutline>;
  area: number;
  entityIds: Set<string>;
}

/** Collect closed part outlines in model space (closed polylines, rects, regions, outer circles) for part-scoped checks. */
function collectClosedPartOutlines(doc: CadDocument, circles: readonly CircleEntity[]): ClosedPartCandidate[] {
  const out: ClosedPartCandidate[] = [];
  const addPart = (id: string, ents: CadEntity[]) => {
    const compiled = compileOutline(ents, doc);
    if (!compiled.closed || !compiled.box) return;
    const area = (compiled.box.maxX - compiled.box.minX) * (compiled.box.maxY - compiled.box.minY);
    if (!(area > 1e-6)) return;
    out.push({ id, outline: compiled, area, entityIds: new Set(ents.map((e) => e.id)) });
  };

  const openLines: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.visible === false || !isLayerVisiblePrintable(doc, e.layer) || isCenterGeometry(e, doc)) continue;
    if (e.type === 'region' || (e.type === 'polyline' && e.closed && e.vertices.length >= 3)) {
      addPart(e.id, [e]);
    } else if (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed)) {
      openLines.push(e);
    }
  }
  // A large circle that strictly encloses at least one smaller circle acts as a circular blank.
  for (const c of circles) {
    if (circles.some((inner) => inner !== c && dist(inner.center, c.center) + inner.radius < c.radius - 1e-4)) {
      addPart(c.id, [c]);
    }
  }
  // Connected closed loops built from separate lines/arcs (e.g. exploded rectangle plate).
  if (openLines.length >= 2 && openLines.length <= 200) {
    const compiled = compileOutline(openLines, doc);
    if (compiled.closed && compiled.box) {
      const area = (compiled.box.maxX - compiled.box.minX) * (compiled.box.maxY - compiled.box.minY);
      if (area > 1e-6) {
        out.push({ id: '__lines__', outline: compiled, area, entityIds: new Set(openLines.map((e) => e.id)) });
      }
    }
  }
  // Sort smallest-area first so nested/closest enclosing part wins.
  out.sort((a, b) => a.area - b.area);
  return out;
}

/**
 * Detect hole callouts whose stated count clearly does not match the drawing (Requirement 3).
 * Read-only: never mutates the document. Works for manual overrides, reopened DXF/DWG, old .f2d, and locked dims.
 */
export function findHoleCountMismatches(doc: CadDocument): HoleCountMismatch[] {
  const modelDims = doc.entities.filter(
    (e): e is DimensionEntity =>
      e.type === 'dimension' &&
      (e.dimType === 'diameter' || e.dimType === 'radius') &&
      e.visible !== false &&
      isLayerVisiblePrintable(doc, e.layer),
  );
  const blockDims: DimensionEntity[] = [];
  const rawGeom: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.visible === false || !isLayerVisiblePrintable(doc, e.layer) || isCenterGeometry(e, doc)) continue;
    if (e.type === 'insert') {
      const resolved = resolveInsertEntities(e, doc);
      for (const ch of resolved) {
        if (ch.visible === false || !isLayerVisiblePrintable(doc, ch.layer) || isCenterGeometry(ch, doc)) continue;
        if (ch.type === 'dimension' && (ch.dimType === 'diameter' || ch.dimType === 'radius')) {
          blockDims.push(ch);
        } else if (GEOMETRY_TYPES.has(ch.type)) {
          rawGeom.push(ch);
        }
      }
    } else if (GEOMETRY_TYPES.has(e.type)) {
      rawGeom.push(e);
    }
  }

  const allDims = [...modelDims, ...blockDims];
  const blockDimSet = new Set<DimensionEntity>(blockDims);

  // Fast exit: nothing to check if no diameter/radius dimension states an explicit count or lost value.
  const hasExplicitOrLost = allDims.some(
    (d) => d.textOverride === LOST_DIMENSION_VALUE.diameter || explicitCalloutCount(d.textOverride) !== null,
  );
  if (!hasExplicitOrLost) return [];

  const recognised = recogniseRoundFeatures(doc, rawGeom, 1e-8);
  let circles = recognised.filter((e): e is CircleEntity => e.type === 'circle' && e.radius > 1e-9);
  if (circles.length > 1) {
    const { duplicates } = inspectHoles(circles, 1e-4);
    if (duplicates.size > 0) circles = circles.filter((c) => !duplicates.has(c));
  }

  const parts = collectClosedPartOutlines(doc, circles);
  const mismatches: HoleCountMismatch[] = [];
  const visitedDims = new Set<DimensionEntity>();

  // 1. Flag lost Desk2D hole callouts ("Ø?") first.
  for (const d of modelDims) {
    if (d.textOverride === LOST_DIMENSION_VALUE.diameter) {
      visitedDims.add(d);
      mismatches.push({
        dimensionIds: [d.id],
        fromBlocks: false,
        declared: 0,
        actual: 0,
        diameter: Number((2 * dist(d.p1, d.p2)).toFixed(4)),
        fixable: false,
      });
    }
  }

  const findEnclosingPart = (pt: Point2D, r: number, excludeId?: string): ClosedPartCandidate | null => {
    for (const part of parts) {
      if (excludeId && part.entityIds.has(excludeId)) continue;
      const tol = Math.max(1e-4, r * 1e-4);
      if (holeInsideCompiledOutline(part.outline, { center: pt, radius: Math.max(r, 1e-6) }, tol)) {
        return part;
      }
    }
    return null;
  };

  for (const d of allDims) {
    if (visitedDims.has(d)) continue;
    const explicit = explicitCalloutCount(d.textOverride);
    if (explicit === null) continue;

    const r = dist(d.p1, d.p2);
    const dia = 2 * r;
    if (!(dia > 1e-6)) continue;
    const diaTol = Math.max(1e-3, dia * 1e-4);
    const anchorCircle = circles.find((c) => isDiameterOrRadiusOnCircle(d, c, Math.max(1e-3, r * 1e-2)));
    const part = anchorCircle
      ? findEnclosingPart(anchorCircle.center, anchorCircle.radius, anchorCircle.id)
      : findEnclosingPart(d.p1, r);

    if (part) {
      // Part-scoped check: count all holes of this diameter strictly inside `part`,
      // and sum all diameter/radius callouts on those holes (or anchored inside `part` with this diameter).
      const partHoles = circles.filter(
        (c) =>
          !part.entityIds.has(c.id) &&
          Math.abs(2 * c.radius - dia) <= diaTol &&
          holeInsideCompiledOutline(part.outline, c, Math.max(1e-4, c.radius * 1e-4)),
      );
      const partCallouts = allDims.filter((cand) => {
        const cr = dist(cand.p1, cand.p2);
        if (Math.abs(2 * cr - dia) > diaTol) return false;
        if (partHoles.some((h) => isDiameterOrRadiusOnCircle(cand, h, Math.max(1e-3, h.radius * 1e-2)))) return true;
        return holeInsideCompiledOutline(part.outline, { center: cand.p1, radius: Math.max(cr, 1e-6) }, Math.max(1e-4, cr * 1e-4));
      });
      for (const pc of partCallouts) visitedDims.add(pc);

      const parsedCounts = partCallouts.map((pc) => calloutCount(pc.textOverride));
      if (parsedCounts.includes(null)) continue; // Uncertain note (e.g. TYP) — never false alarm
      const declaredTotal = parsedCounts.reduce<number>((sum, n) => sum + (n ?? 0), 0);

      if (declaredTotal !== partHoles.length) {
        const topIds = partCallouts.filter((pc) => !blockDimSet.has(pc)).map((pc) => pc.id);
        const fromBlocks = partCallouts.some((pc) => blockDimSet.has(pc));
        const soleUnlocked =
          partCallouts.length === 1 &&
          !fromBlocks &&
          !isEntityLocked(partCallouts[0], doc) &&
          partHoles.length >= 1 &&
          canRewriteCalloutCount(partCallouts[0].textOverride);
        mismatches.push({
          dimensionIds: topIds,
          fromBlocks,
          declared: declaredTotal,
          actual: partHoles.length,
          diameter: Number(dia.toFixed(4)),
          fixable: soleUnlocked,
        });
      }
    } else {
      // Free-standing (no enclosing closed outline): only flag when declared count exceeds ALL matching holes in the drawing.
      const freeCallouts = allDims.filter((cand) => {
        if (visitedDims.has(cand)) return false;
        const cr = dist(cand.p1, cand.p2);
        if (Math.abs(2 * cr - dia) > diaTol) return false;
        const anc = circles.find((c) => isDiameterOrRadiusOnCircle(cand, c, Math.max(1e-3, cr * 1e-2)));
        const p = anc ? findEnclosingPart(anc.center, anc.radius, anc.id) : findEnclosingPart(cand.p1, cr);
        return p === null;
      });
      for (const fc of freeCallouts) visitedDims.add(fc);
      const parsedCounts = freeCallouts.map((fc) => calloutCount(fc.textOverride));
      if (parsedCounts.includes(null)) continue;
      const declaredTotal = parsedCounts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
      const matchingCircles = circles.filter((c) => Math.abs(2 * c.radius - dia) <= diaTol);
      if (declaredTotal > matchingCircles.length) {
        const topIds = freeCallouts.filter((fc) => !blockDimSet.has(fc)).map((fc) => fc.id);
        const fromBlocks = freeCallouts.some((fc) => blockDimSet.has(fc));
        const soleUnlocked =
          freeCallouts.length === 1 &&
          !fromBlocks &&
          !isEntityLocked(freeCallouts[0], doc) &&
          matchingCircles.length >= 1 &&
          canRewriteCalloutCount(freeCallouts[0].textOverride);
        mismatches.push({
          dimensionIds: topIds,
          fromBlocks,
          declared: declaredTotal,
          actual: matchingCircles.length,
          diameter: Number(dia.toFixed(4)),
          fixable: soleUnlocked,
        });
      }
    }
  }

  return mismatches;
}

function canRewriteCalloutCount(textOverride: string | undefined): boolean {
  if (!textOverride) return false;
  return (
    EXPLICIT_COUNT_TIMES.test(textOverride) ||
    EXPLICIT_COUNT_WORD.test(textOverride) ||
    EXPLICIT_COUNT_DASH.test(textOverride)
  );
}

/** Rewrite an explicit hole count inside `textOverride` when the user explicitly chooses the Pre-Export Check fix. */
export function rewriteCalloutCount(textOverride: string, nextCount: number): string | undefined {
  if (nextCount <= 1) {
    // Plain "2x <>" / "4× <>" -> clear override completely so Desk2D shows clean "Ø12" without "1x".
    if (/^\s*\(?\s*\d{1,4}\s*[x×-–]\s*\)?\s*<>\s*$/i.test(textOverride)) {
      return undefined;
    }
    // Strip leading "2x " / "2- " while preserving extra user text like "<> THRU".
    const stripped = textOverride
      .replace(/^\s*\(?\s*\d{1,4}\s*[x×]\s*\)?\s*/i, '')
      .replace(/^\s*\(?\s*\d{1,4}\s*[-–]\s*(?=<>|[⌀Øø]|%%c)/i, '')
      .trim();
    if (stripped === '<>') return undefined;
    if (stripped && stripped !== textOverride.trim()) return stripped;
  }
  if (EXPLICIT_COUNT_TIMES.test(textOverride)) {
    return textOverride.replace(/((?:^|[\s([,;:]))\d{1,4}(\s*[x×](?!\s*\d))/i, `$1${nextCount}$2`);
  }
  if (EXPLICIT_COUNT_WORD.test(textOverride)) {
    return textOverride.replace(
      /((?:^|[\s([,;:]))\d{1,4}(\s*(?:holes?|places?|plcs?|pl|off|nos|pcs|pos|huller|hul|stk)(?![a-zæøå]))/i,
      `$1${nextCount}$2`,
    );
  }
  if (EXPLICIT_COUNT_DASH.test(textOverride)) {
    return textOverride.replace(/(^\s*\(?\s*)\d{1,4}(\s*[-–]\s*(?=<>|[⌀Øø]|%%c))/i, `$1${nextCount}$2`);
  }
  return textOverride;
}

/** Apply explicit user-triggered Pre-Export Check fix to all fixable mismatched hole counts. */
export function applyHoleCountFixes(doc: CadDocument): { doc: CadDocument; changed: number } {
  const mismatches = findHoleCountMismatches(doc).filter((m) => m.fixable && m.dimensionIds.length === 1);
  if (mismatches.length === 0) return { doc, changed: 0 };
  const byDimId = new Map(mismatches.map((m) => [m.dimensionIds[0], m]));
  let changed = 0;
  const entities = doc.entities.map((e) => {
    if (e.type !== 'dimension') return e;
    const m = byDimId.get(e.id);
    if (!m || !e.textOverride || isEntityLocked(e, doc)) return e;
    const nextOverride = rewriteCalloutCount(e.textOverride, m.actual);
    if (nextOverride === e.textOverride) return e;
    changed++;
    if (nextOverride === undefined) {
      const { textOverride: _drop, ...rest } = e;
      void _drop;
      return rest as DimensionEntity;
    }
    return { ...e, textOverride: nextOverride };
  });
  return { doc: changed > 0 ? { ...doc, entities } : doc, changed };
}
