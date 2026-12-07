import {
  angleBetweenPoints,
  blendCurves,
  booleanLoops2D,
  BooleanOp,
  dist,
  generateHelix2D,
  matBlockTransform,
  Point2D,
  polygonBooleanArea,
  reversePoints,
  reversePolylineVertices,
  sampleArc,
  samplePolyline,
  unitDir,
} from '@geom/index';
import {
  addDimensionBreak,
  alignMultileaders,
  ArcTextEntity,
  auditAndRecoverDocument,
  bindXrefIntoDocument,
  breakEntityAtPoints,
  burstBlockInsert,
  CadDocument,
  CadEntity,
  changeTextCase,
  clipEntitiesToPolygon,
  clipImageEntity,
  clipXrefEntity,
  cloneEntity,
  createArcTextEntity,
  createId,
  createJoggedRadiusDim,
  createQuickDimensions,
  createSuperHatchPattern,
  detectEnclosedLoops,
  DimensionalConstraintKind,
  entityDistanceToPoint,
  explodeTextToPolylines,
  missingStrokeGlyphs,
  flattenDocument2D,
  GeometricConstraintKind,
  GradientEntity,
  isEntityLocked,
  isEntityVisible,
  layerDeleteForce,
  layerFreezeByEntity,
  layerMakeCurrent,
  layerMerge,
  layerThawAll,
  makeBaseProps,
  ParametricConstraint,
  pickBestEntity,
  RegionEntity,
  resolveDynamicInsertEntities,
  selectEntitiesByFence,
  selectEntitiesByLasso,
  selectSimilarEntities,
  setDimensionInspection,
  spaceDimensionsEvenly,
  syncBlockAttributes,
  transformEntityByMatrix,
} from '@core/index';
import {
  analyzeParametricDof,
  anchorsForConstraints,
  explainConstraintFailure,
  constraintKindName,
  describeConstraint,
  paramLang,
  planMinimalAutoConstraints,
  paramMsg,
  bindDimensionAssociations,
  closestEndpointIndex,
  closestPolylineEdgeIndices,
  deleteConstraintsForEntities,
  isEntityCompatibleForConstraint,
  measureConstraintDefaultValue,
  remapConstraintsAfterReverse,
  solveConstraints,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  closeCornerForCoincident,
  isWholeEntityFix,
  type InteractiveConstraintPickSpec,
  exactValueText,
  evalParamExpr,
  resolveParameters,
  dimensionValueMustBePositive,
} from '@parametric/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

function entityToClosedLoops(ent: CadEntity): Point2D[][] | null {
  if (ent.type === 'region' || ent.type === 'hatch' || ent.type === 'gradient') {
    return ent.loops.length > 0 ? ent.loops : null;
  }
  if (ent.type === 'polyline' && ent.closed && ent.vertices.length >= 3) {
    return [samplePolyline(ent.vertices, true)];
  }
  if (ent.type === 'circle') {
    return [
      sampleArc(
        { center: ent.center, radius: ent.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false },
        48,
      ).slice(0, -1),
    ];
  }
  if (ent.type === 'wipeout' && ent.points.length >= 3) {
    return [ent.points];
  }
  return null;
}

function getEndpointAndTangent(ent: CadEntity, nearPt: Point2D): { point: Point2D; tangent: Point2D } | null {
  if (ent.type === 'line') {
    const d1 = dist(nearPt, ent.p1);
    const d2 = dist(nearPt, ent.p2);
    if (d1 <= d2) return { point: ent.p1, tangent: unitDir(ent.p2, ent.p1) };
    return { point: ent.p2, tangent: unitDir(ent.p1, ent.p2) };
  }
  if (ent.type === 'polyline' && !ent.closed && ent.vertices.length >= 2) {
    const v0 = ent.vertices[0];
    const vN = ent.vertices[ent.vertices.length - 1];
    if (dist(nearPt, v0) <= dist(nearPt, vN)) {
      return { point: { x: v0.x, y: v0.y }, tangent: unitDir(ent.vertices[1], v0) };
    }
    return { point: { x: vN.x, y: vN.y }, tangent: unitDir(ent.vertices[ent.vertices.length - 2], vN) };
  }
  if (ent.type === 'spline' && !ent.closed && ent.points.length >= 2) {
    const p0 = ent.points[0];
    const pN = ent.points[ent.points.length - 1];
    if (dist(nearPt, p0) <= dist(nearPt, pN)) {
      return { point: p0, tangent: unitDir(ent.points[1], p0) };
    }
    return { point: pN, tangent: unitDir(ent.points[ent.points.length - 2], pN) };
  }
  if (ent.type === 'arc') {
    const pStart = {
      x: ent.center.x + ent.radius * Math.cos(ent.startAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.startAngle),
    };
    const pEnd = {
      x: ent.center.x + ent.radius * Math.cos(ent.endAngle),
      y: ent.center.y + ent.radius * Math.sin(ent.endAngle),
    };
    if (dist(nearPt, pStart) <= dist(nearPt, pEnd)) {
      return {
        point: pStart,
        tangent: { x: Math.sin(ent.startAngle), y: -Math.cos(ent.startAngle) },
      };
    }
    return {
      point: pEnd,
      tangent: { x: -Math.sin(ent.endAngle), y: Math.cos(ent.endAngle) },
    };
  }
  return null;
}

const DIRECT_GEOM_CONSTRAINTS: Record<
  string,
  { kind: GeometricConstraintKind; arity: 1 | 2 | 3; label: string }
> = {
  GCHORIZONTAL: { kind: 'horizontal', arity: 1, label: 'Horizontal' },
  GCVERTICAL: { kind: 'vertical', arity: 1, label: 'Vertical' },
  GCFIX: { kind: 'fix', arity: 1, label: 'Fix' },
  GCCOINCIDENT: { kind: 'coincident', arity: 2, label: 'Coincident' },
  GCPARALLEL: { kind: 'parallel', arity: 2, label: 'Parallel' },
  GCPERPENDICULAR: { kind: 'perpendicular', arity: 2, label: 'Perpendicular' },
  GCTANGENT: { kind: 'tangent', arity: 2, label: 'Tangent' },
  GCCONCENTRIC: { kind: 'concentric', arity: 2, label: 'Concentric' },
  GCEQUAL: { kind: 'equal', arity: 2, label: 'Equal' },
  GCCOLLINEAR: { kind: 'collinear', arity: 2, label: 'Collinear' },
  GCSMOOTH: { kind: 'smooth', arity: 2, label: 'Smooth' },
  GCSYMMETRIC: { kind: 'symmetric', arity: 3, label: 'Symmetric' },
};

const DIRECT_DIM_CONSTRAINTS: Record<
  string,
  { kind: DimensionalConstraintKind; label: string; allowTwo: boolean }
> = {
  DCDISTANCE: { kind: 'distance', label: 'Distance', allowTwo: true },
  DCHORIZ: { kind: 'horizontalDist', label: 'Horiz Dist', allowTwo: true },
  DCVERT: { kind: 'verticalDist', label: 'Vert Dist', allowTwo: true },
  DCRADIUS: { kind: 'radius', label: 'Radius', allowTwo: false },
  DCDIAMETER: { kind: 'diameter', label: 'Diameter', allowTwo: false },
  DCANGLE: { kind: 'angle', label: 'Angle', allowTwo: true },
};

export const DIRECT_GEOM_CONSTRAINT_NAMES = new Set(Object.keys(DIRECT_GEOM_CONSTRAINTS));
export const DIRECT_DIM_CONSTRAINT_NAMES = new Set(Object.keys(DIRECT_DIM_CONSTRAINTS));

function applyAutoConstraintsFast(
  baseDoc: CadDocument,
  candidates: readonly ParametricConstraint[],
): { doc: CadDocument; acceptedCount: number; skippedByBudget: number } {
  const baseConstraints = baseDoc.constraints ?? [];
  const entityMap = new Map<string, CadEntity>();
  for (const e of baseDoc.entities) entityMap.set(e.id, e);

  const candidateEntityIds = new Set<string>();
  for (const c of candidates) {
    for (const id of c.entityIds) candidateEntityIds.add(id);
  }
  if (candidateEntityIds.size === 0) return { doc: baseDoc, acceptedCount: 0, skippedByBudget: 0 };

  // 1. Identify pre-existing broken constraint components ONLY among base components touched by `candidates`!
  //    Single-pass Union-Find over `baseConstraints` in O(C_base) so unrelated components (e.g. 10,000 fixed lines)
  //    are never extracted or solved when only 2 free lines are selected!
  const brokenBaseEntityIds = new Set<string>();
  const baseParent = new Map<string, string>();
  const baseFind = (x: string): string => {
    let r = x;
    while (baseParent.has(r) && baseParent.get(r) !== r) r = baseParent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const nxt = baseParent.get(cur)!;
      baseParent.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const baseUnion = (a: string, b: string) => {
    const ra = baseFind(a);
    const rb = baseFind(b);
    if (ra !== rb) baseParent.set(ra, rb);
  };
  if (baseConstraints.length > 0) {
    for (const c of baseConstraints) {
      if (c.entityIds.length === 0) continue;
      const first = c.entityIds[0];
      if (!baseParent.has(first)) baseParent.set(first, first);
      for (let i = 1; i < c.entityIds.length; i++) {
        const id = c.entityIds[i];
        if (!baseParent.has(id)) baseParent.set(id, id);
        baseUnion(first, id);
      }
    }
    const touchedBaseRoots = new Set<string>();
    for (const id of candidateEntityIds) {
      if (baseParent.has(id)) touchedBaseRoots.add(baseFind(id));
    }
    if (touchedBaseRoots.size > 0) {
      const baseCompCons = new Map<string, ParametricConstraint[]>();
      const baseCompEntIds = new Map<string, Set<string>>();
      for (const c of baseConstraints) {
        if (c.entityIds.length === 0) continue;
        const root = baseFind(c.entityIds[0]);
        if (!touchedBaseRoots.has(root)) continue;
        let cArr = baseCompCons.get(root);
        if (!cArr) {
          cArr = [];
          baseCompCons.set(root, cArr);
        }
        cArr.push(c);
        let eSet = baseCompEntIds.get(root);
        if (!eSet) {
          eSet = new Set<string>();
          baseCompEntIds.set(root, eSet);
        }
        for (const id of c.entityIds) eSet.add(id);
      }
      for (const [root, compCons] of baseCompCons.entries()) {
        const compEntIdSet = baseCompEntIds.get(root)!;
        const compEnts: CadEntity[] = [];
        for (const id of compEntIdSet) {
          const ent = entityMap.get(id);
          if (ent) compEnts.push(ent);
        }
        const baseSolved = solveConstraintsSafe({ ...baseDoc, entities: compEnts, constraints: compCons });
        if (baseSolved.rolledBack) {
          for (const id of compEntIdSet) brokenBaseEntityIds.add(id);
        }
      }
    }
  }

  // 2. Identify fixed/locked entities (matching solver.ts: ANY `fix` constraint locks the entity, even if indexed!),
  //    all entities participating in any existing base constraint, and existing single-entity base constraints.
  const fixedIds = new Set<string>();
  const baseConstrainedIds = new Set<string>();
  const baseSingleByEnt = new Map<string, ParametricConstraint[]>();
  for (const c of baseConstraints) {
    if (isWholeEntityFix(c)) {
      for (const id of c.entityIds) fixedIds.add(id);
    }
    for (const id of c.entityIds) baseConstrainedIds.add(id);
    if (c.entityIds.length === 1 && candidateEntityIds.has(c.entityIds[0])) {
      const eid = c.entityIds[0];
      const arr = baseSingleByEnt.get(eid);
      if (arr) arr.push(c);
      else baseSingleByEnt.set(eid, [c]);
    }
  }
  for (const id of candidateEntityIds) {
    const ent = entityMap.get(id);
    if (ent && isEntityLocked(ent, baseDoc)) {
      fixedIds.add(id);
      baseConstrainedIds.add(id);
    }
  }

  // 16 iterations lets balanced Gauss-Seidel (0.5 step) converge mixed (fixed, free) coincidences in ~4 iters,
  // while fixed-only / fixed-to-fixed unsatisfiable checks still exit immediately on iter 0!
  const isMiniSatisfied = (ents: CadEntity[], cons: ParametricConstraint[]): boolean => {
    const mini = solveConstraints({ ...baseDoc, entities: ents, constraints: cons }, 16, 1e-6, {
      skipAssociativeSync: true,
    });
    return mini.converged && Number.isFinite(mini.maxError);
  };

  // Pre-filter candidates touching broken base components, unsatisfiable fixed/locked entities,
  // or conflicting existing single-entity base constraints (e.g. verticalDist=9e-6 vs horizontal) in O(1) each!
  const filteredCandidates: ParametricConstraint[] = [];
  for (const c of candidates) {
    if (c.entityIds.length === 0) continue;
    if (brokenBaseEntityIds.size > 0 && c.entityIds.some((id) => brokenBaseEntityIds.has(id))) continue;
    if (c.entityIds.length === 1) {
      const eid = c.entityIds[0];
      const existingSingle = baseSingleByEnt.get(eid);
      if (fixedIds.has(eid) || (existingSingle && existingSingle.length > 0)) {
        const ent = entityMap.get(eid);
        if (!ent) continue;
        const miniCons: ParametricConstraint[] = [];
        if (fixedIds.has(eid)) {
          miniCons.push({ id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [eid] });
        }
        if (existingSingle) {
          for (const ec of existingSingle) miniCons.push(ec);
        }
        miniCons.push(c);
        if (!isMiniSatisfied([ent], miniCons)) continue;
      }
    } else if (c.entityIds.length === 2 && fixedIds.has(c.entityIds[0]) && fixedIds.has(c.entityIds[1])) {
      const e1 = entityMap.get(c.entityIds[0]);
      const e2 = entityMap.get(c.entityIds[1]);
      if (
        !e1 ||
        !e2 ||
        !isMiniSatisfied(
          [e1, e2],
          [
            { id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [e1.id] },
            { id: '_fx1', category: 'geometric', kind: 'fix', entityIds: [e2.id] },
            c,
          ],
        )
      ) {
        continue;
      }
    }
    filteredCandidates.push(c);
  }
  if (filteredCandidates.length === 0) return { doc: baseDoc, acceptedCount: 0, skippedByBudget: 0 };

  // 3. Group surviving candidates into connected components over (existing ∪ filteredCandidates) via Union-Find.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const nxt = parent.get(cur)!;
      parent.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const linkConstraint = (c: ParametricConstraint) => {
    if (c.entityIds.length === 0) return;
    const first = c.entityIds[0];
    if (!parent.has(first)) parent.set(first, first);
    for (let i = 1; i < c.entityIds.length; i++) {
      const id = c.entityIds[i];
      if (!parent.has(id)) parent.set(id, id);
      union(first, id);
    }
  };
  for (const c of baseConstraints) linkConstraint(c);
  for (const c of filteredCandidates) linkConstraint(c);

  const groups = new Map<string, { entityIds: Set<string>; candidates: ParametricConstraint[] }>();
  for (const c of filteredCandidates) {
    const root = find(c.entityIds[0]);
    let g = groups.get(root);
    if (!g) {
      g = { entityIds: new Set<string>(), candidates: [] };
      groups.set(root, g);
    }
    g.candidates.push(c);
    for (const id of c.entityIds) g.entityIds.add(id);
  }

  // Stack-safe array append helper (avoids `push(...batch)` RangeError on >100k constraints!).
  const appendAll = <T>(dst: T[], src: readonly T[]): void => {
    for (let i = 0; i < src.length; i++) dst.push(src[i]);
  };

  // Binary-split batch validation on an isolated component sub-document with bounded solve budget.
  const MAX_BATCH_SOLVES = 48;
  const validateBatch = (
    subDoc: CadDocument,
    batch: readonly ParametricConstraint[],
    acceptedOut: ParametricConstraint[],
    budget: { solves: number; skipped: number },
  ): CadDocument => {
    if (batch.length === 0) return subDoc;
    if (budget.solves >= MAX_BATCH_SOLVES) {
      budget.skipped += batch.length;
      return subDoc;
    }
    budget.solves++;
    const nextCons = (subDoc.constraints ?? []).slice();
    appendAll(nextCons, batch);
    const trial: CadDocument = { ...subDoc, constraints: nextCons };
    const solved = solveConstraintsSafe(trial);
    if (!solved.rolledBack) {
      appendAll(acceptedOut, batch);
      return solved.doc;
    }
    if (batch.length === 1) return subDoc;
    if (budget.solves >= MAX_BATCH_SOLVES) {
      budget.skipped += batch.length;
      return subDoc;
    }
    const mid = Math.floor(batch.length / 2);
    const afterLeft = validateBatch(subDoc, batch.slice(0, mid), acceptedOut, budget);
    return validateBatch(afterLeft, batch.slice(mid), acceptedOut, budget);
  };

  // Single-pass partitioning of base constraints into ONLY the active candidate groups in O(C_base)
  // (avoids O(G * (E + C_base)) per-group adjacency rebuilds when many disjoint candidate groups exist!).
  const groupBaseCons = new Map<string, ParametricConstraint[]>();
  const groupAllEntIds = new Map<string, Set<string>>();
  for (const [root, g] of groups.entries()) {
    groupAllEntIds.set(root, new Set<string>(g.entityIds));
  }
  for (const c of baseConstraints) {
    if (c.entityIds.length === 0) continue;
    const root = find(c.entityIds[0]);
    const eSet = groupAllEntIds.get(root);
    if (!eSet) continue;
    let cArr = groupBaseCons.get(root);
    if (!cArr) {
      cArr = [];
      groupBaseCons.set(root, cArr);
    }
    cArr.push(c);
    for (const id of c.entityIds) eSet.add(id);
  }

  const finalSolvedById = new Map<string, CadEntity>();
  const allAccepted: ParametricConstraint[] = [];
  let skippedByBudget = 0;

  for (const [root, g] of groups.entries()) {
    const compEntIds = groupAllEntIds.get(root)!;
    const subEntities: CadEntity[] = [];
    for (const id of compEntIds) {
      const ent = entityMap.get(id);
      if (ent) subEntities.push(ent);
    }
    const acceptedInGroup: ParametricConstraint[] = [];
    const cleanSingle: ParametricConstraint[] = [];
    const mixedSingle: ParametricConstraint[] = [];
    const cleanMulti: ParametricConstraint[] = [];
    const mixedMultiRaw: ParametricConstraint[] = [];
    for (const c of g.candidates) {
      const touchesBase = c.entityIds.some((id) => baseConstrainedIds.has(id));
      if (c.entityIds.length <= 1) {
        if (touchesBase) mixedSingle.push(c);
        else cleanSingle.push(c);
      } else {
        if (touchesBase) mixedMultiRaw.push(c);
        else cleanMulti.push(c);
      }
    }

    const budget = { solves: 0, skipped: 0 };
    // Validate clean free entities (single then pairs) on a clean-only sub-doc FIRST, and base-constrained
    // single candidates on a base-only sub-doc (disjoint until mixedMulti!), so failing base-constrained
    // solves never re-evaluate O(N_free^2) clean parallel pairs!
    const cleanEntities: CadEntity[] = [];
    const baseEntities: CadEntity[] = [];
    for (const ent of subEntities) {
      if (baseConstrainedIds.has(ent.id)) baseEntities.push(ent);
      else cleanEntities.push(ent);
    }
    let cleanSubDoc: CadDocument = { ...baseDoc, entities: cleanEntities, constraints: [] };
    cleanSubDoc = validateBatch(cleanSubDoc, cleanSingle, acceptedInGroup, budget);
    cleanSubDoc = validateBatch(cleanSubDoc, cleanMulti, acceptedInGroup, budget);

    let mixedBaseDoc: CadDocument = { ...baseDoc, entities: baseEntities, constraints: groupBaseCons.get(root) ?? [] };
    mixedBaseDoc = validateBatch(mixedBaseDoc, mixedSingle, acceptedInGroup, budget);

    const mergedSubEntities = cleanSubDoc.entities.concat(mixedBaseDoc.entities);
    const mergedSubCons = (mixedBaseDoc.constraints ?? []).slice();
    appendAll(mergedSubCons, cleanSubDoc.constraints ?? []);
    let subDoc: CadDocument = { ...baseDoc, entities: mergedSubEntities, constraints: mergedSubCons };

    // Pre-filter pair candidates touching fixed/locked entities or entities with existing single-entity
    // constraints (e.g. verticalDist=9e-6) against already-accepted single-entity constraints — skip if budget spent!
    let survivingMixedMulti = mixedMultiRaw;
    if (
      mixedMultiRaw.length > 0 &&
      budget.solves < MAX_BATCH_SOLVES &&
      (fixedIds.size > 0 || baseSingleByEnt.size > 0)
    ) {
      const subEntMap = new Map<string, CadEntity>();
      for (const e of subDoc.entities) subEntMap.set(e.id, e);
      const singleByEnt = new Map<string, ParametricConstraint[]>();
      for (const c of subDoc.constraints ?? []) {
        if (c.entityIds.length === 1) {
          const eid = c.entityIds[0];
          const arr = singleByEnt.get(eid);
          if (arr) arr.push(c);
          else singleByEnt.set(eid, [c]);
        }
      }
      survivingMixedMulti = [];
      for (const c of mixedMultiRaw) {
        if (c.entityIds.length === 2) {
          const id0 = c.entityIds[0];
          const id1 = c.entityIds[1];
          const f0 = fixedIds.has(id0);
          const f1 = fixedIds.has(id1);
          const hasBaseSingle0 = baseSingleByEnt.has(id0);
          const hasBaseSingle1 = baseSingleByEnt.has(id1);
          if (f0 !== f1 || hasBaseSingle0 || hasBaseSingle1) {
            const e0 = subEntMap.get(id0);
            const e1 = subEntMap.get(id1);
            if (!e0 || !e1) continue;
            const miniCons: ParametricConstraint[] = [];
            if (f0) miniCons.push({ id: '_fx0', category: 'geometric', kind: 'fix', entityIds: [id0] });
            if (f1) miniCons.push({ id: '_fx1', category: 'geometric', kind: 'fix', entityIds: [id1] });
            const s0 = singleByEnt.get(id0);
            if (s0) for (const sc of s0) miniCons.push(sc);
            const s1 = singleByEnt.get(id1);
            if (s1) for (const sc of s1) miniCons.push(sc);
            miniCons.push(c);
            if (!isMiniSatisfied([e0, e1], miniCons)) continue;
          }
        }
        survivingMixedMulti.push(c);
      }
    }

    subDoc = validateBatch(subDoc, survivingMixedMulti, acceptedInGroup, budget);
    skippedByBudget += budget.skipped;

    if (acceptedInGroup.length > 0) {
      for (const e of subDoc.entities) finalSolvedById.set(e.id, e);
      appendAll(allAccepted, acceptedInGroup);
    }
  }

  if (allAccepted.length === 0) {
    return { doc: baseDoc, acceptedCount: 0, skippedByBudget };
  }
  const mergedConstraints = baseConstraints.slice();
  appendAll(mergedConstraints, allAccepted);
  return {
    doc: {
      ...baseDoc,
      entities: baseDoc.entities.map((e) => finalSolvedById.get(e.id) ?? e),
      constraints: mergedConstraints,
    },
    acceptedCount: allAccepted.length,
    skippedByBudget,
  };
}

function applyDirectConstraintPatch(
  originalDoc: CadDocument,
  inputConstraints: readonly ParametricConstraint[],
): { doc: CadDocument; warning?: string; rolledBack: boolean; redundant?: boolean; removableIds?: string[] } {
  const newIds = new Set(inputConstraints.map((c) => c.id));
  let doc = originalDoc;
  // Work on a copy: the same array is replayed by docPatch, so it must not be changed here.
  const constraintsToAdd: ParametricConstraint[] = [];
  for (const c of inputConstraints) {
    const closed = closeCornerForCoincident(doc, c);
    doc = closed.doc;
    constraintsToAdd.push(closed.constraint);
  }
  const withCon: CadDocument = {
    ...doc,
    constraints: [...(doc.constraints ?? []), ...constraintsToAdd],
    settings: { ...doc.settings, showConstraints: true },
  };
  const dof = analyzeParametricDof(withCon);
  const nonRedundant = constraintsToAdd.filter((c) => !dof.redundantConstraintIds.includes(c.id));
  if (nonRedundant.length === 0 && newIds.size > 0) {
    return { doc: originalDoc, warning: paramMsg('redundantSkip'), rolledBack: true, redundant: true };
  }
  const cleanDoc: CadDocument =
    nonRedundant.length === constraintsToAdd.length
      ? withCon
      : { ...doc, constraints: [...(doc.constraints ?? []), ...nonRedundant], settings: { ...doc.settings, showConstraints: true } };
  const scopeEntityIds = new Set(nonRedundant.flatMap((c) => c.entityIds));
  const solved = solveConstraintsSafe(
    cleanDoc,
    scopeEntityIds.size > 0
      ? { scopeEntityIds, minimalChange: anchorsForConstraints(nonRedundant) }
      : undefined,
  );
  if (solved.rolledBack) {
    const why = explainConstraintFailure(cleanDoc, nonRedundant.map((c) => c.id));
    return { doc: originalDoc, warning: why.message, rolledBack: true, removableIds: why.removableIds };
  }
  return { doc: solved.doc, rolledBack: false };
}

function delConstraintPickState(total: number, entityIds: string[] = [], affected = 0): ActiveCommandState {
  const da = paramLang() === 'da';
  return {
    name: 'DELCONSTRAINT',
    step: 0,
    mode: 'PICK',
    prompt:
      entityIds.length > 0
        ? paramMsg('delPickedPrompt', { m: entityIds.length, n: affected })
        : paramMsg('delPrompt', { n: total }),
    options: [
      ...(entityIds.length > 0 ? [{ label: da ? 'Fjern bindinger' : 'Remove constraints', keyword: 'DONE' }] : []),
      { label: da ? `Alle ${total}…` : `All ${total}…`, keyword: 'ALL' },
      { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
    ],
    points: [],
    entityIds,
  };
}

/** Pending one-click conflict remedy (remove the blocking existing constraint and apply). */
interface ConflictPending {
  cmd: string;
  removeId: string;
  /** Direct GC / DC constraints to apply after removing the blocking one. */
  constraints?: ParametricConstraint[];
  /** Builder canvas-pick path (CONSTRAIN_PICK): re-run the safe apply with the blocking rule removed. */
  spec?: InteractiveConstraintPickSpec;
  entityIds?: string[];
  /** Editing an existing dimension (badge value): apply this patch to that constraint (null = clear the key). */
  update?: { id: string; patch: Record<string, unknown> };
  /** The constraints when the fix was offered; if they changed since, the offer is stale and is not applied. */
  stamp?: string;
  /** DC value step: "Change value" (or typing a new value) returns here. */
  back?: ActiveCommandState;
  /** Repeating commands continue here after Remove & apply / Cancel. */
  next?: ActiveCommandState;
}

/** Cheap fingerprint of the constraint list (ids + values) to detect a stale conflict offer. */
function constraintsStamp(doc: CadDocument): string {
  return (doc.constraints ?? []).map((c) => `${c.id}:${c.expression ?? ''}:${c.targetValue ?? ''}:${c.parameterName ?? ''}`).join('|');
}

/**
 * One-click conflict remedy shared by every constraint entry point: offers "Remove <blocking rule> & apply",
 * "Change value" (dimensions) and Cancel. Returns null when there is no single removable rule to offer.
 */
export function conflictResolveState(
  cmdName: string,
  doc: CadDocument,
  payload: {
    constraints?: ParametricConstraint[];
    spec?: InteractiveConstraintPickSpec;
    entityIds?: string[];
    update?: { id: string; patch: Record<string, unknown> };
  },
  removableIds: readonly string[] | undefined,
  opts: { back?: ActiveCommandState; next?: ActiveCommandState } = {},
): ActiveCommandState | null {
  const removeId = removableIds?.[0];
  const blocking = removeId ? (doc.constraints ?? []).find((c) => c.id === removeId) : undefined;
  if (!blocking || !removeId) return null;
  const da = paramLang() === 'da';
  const what = describeConstraint(blocking, doc);
  const pending: ConflictPending = { cmd: cmdName, removeId, stamp: constraintsStamp(doc), ...payload, ...opts };
  const options = [{ label: da ? `Fjern "${what}" og anvend` : `Remove "${what}" & apply`, keyword: 'REMOVE' }];
  if (opts.back) options.push({ label: da ? 'Ret værdi' : 'Change value', keyword: 'VALUE' });
  options.push({ label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' });
  return {
    name: 'CONSTRAINT_RESOLVE',
    step: 0,
    prompt: da
      ? `${cmdName}: Fjern "${what}" og anvend den nye binding${opts.back ? ', eller skriv en ny værdi' : ''}:`
      : `${cmdName}: Remove "${what}" and apply the new constraint${opts.back ? ', or type a new value' : ''}:`,
    options,
    points: [],
    pendingText: JSON.stringify(pending),
  };
}

/** End/vertex points a point-level Fix can pin (index → position). */
function fixablePoints(e: CadEntity): Array<{ index: number; p: Point2D }> {
  switch (e.type) {
    case 'line':
      return [{ index: 0, p: e.p1 }, { index: 1, p: e.p2 }];
    case 'arc':
      return [
        { index: 0, p: { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) } },
        { index: 1, p: { x: e.center.x + e.radius * Math.cos(e.endAngle), y: e.center.y + e.radius * Math.sin(e.endAngle) } },
      ];
    case 'polyline':
      return e.vertices.map((v, index) => ({ index, p: { x: v.x, y: v.y } }));
    default:
      return [];
  }
}

function buildGeomConstraintForSingle(
  kind: GeometricConstraintKind,
  e: CadEntity,
  clickPt?: Point2D,
  /** GCFIX: a click within this distance of an end/vertex locks only that point. */
  pointFixTol?: number,
): ParametricConstraint {
  let pointIndices: number[] | undefined;
  let anchorPoints: Array<{ x: number; y: number }> | undefined;
  if ((kind === 'horizontal' || kind === 'vertical') && e.type === 'polyline' && clickPt) {
    pointIndices = closestPolylineEdgeIndices(e, clickPt);
  }
  if (kind === 'fix' && clickPt && pointFixTol !== undefined && pointFixTol > 0) {
    let best: { index: number; p: Point2D } | null = null;
    // Only a click clearly at an end pins that point: within the pick tolerance AND within a quarter of the
    // shortest segment, so on a short line (or zoomed out) a click on the line still locks the whole object.
    const cands = fixablePoints(e);
    let minSeg = Infinity;
    for (let k = 1; k < cands.length; k++) {
      minSeg = Math.min(minSeg, Math.hypot(cands[k].p.x - cands[k - 1].p.x, cands[k].p.y - cands[k - 1].p.y));
    }
    let bestD = Number.isFinite(minSeg) ? Math.min(pointFixTol, minSeg / 4) : pointFixTol;
    for (const cand of cands) {
      const d = Math.hypot(cand.p.x - clickPt.x, cand.p.y - clickPt.y);
      if (d <= bestD) {
        bestD = d;
        best = cand;
      }
    }
    if (best) {
      pointIndices = [best.index];
      anchorPoints = [{ x: best.p.x, y: best.p.y }];
    }
  }
  return {
    id: createId('con'),
    category: 'geometric',
    kind,
    entityIds: [e.id],
    ...(pointIndices ? { pointIndices } : {}),
    ...(anchorPoints ? { anchorPoints } : {}),
  };
}

function buildGeomConstraintForPair(
  kind: GeometricConstraintKind,
  e1: CadEntity,
  e2: CadEntity,
  p1?: Point2D,
  p2?: Point2D,
  axisId?: string,
): ParametricConstraint {
  let pointIndices: number[] | undefined;
  if ((kind === 'coincident' || kind === 'smooth') && p1 && p2) {
    const i1 = closestEndpointIndex(e1, p1, kind === 'coincident');
    const i2 = closestEndpointIndex(e2, p2, kind === 'coincident');
    // Two lines clicked somewhere along their length (not clearly at an end): join the nearest pair of ends — a
    // click in the middle must never swing a line across the drawing to its far end.
    const clearlyAtEnd = (e: CadEntity, p: Point2D, i: number | undefined): boolean => {
      if (e.type !== 'line' || i === undefined) return true;
      const end = i === 0 ? e.p1 : e.p2;
      return Math.hypot(p.x - end.x, p.y - end.y) <= Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) / 4;
    };
    const vague = kind === 'coincident' && e1.type === 'line' && e2.type === 'line' && !(clearlyAtEnd(e1, p1, i1) && clearlyAtEnd(e2, p2, i2));
    if (i1 !== undefined && i2 !== undefined && !vague) pointIndices = [i1, i2];
  } else if (
    (kind === 'parallel' || kind === 'perpendicular' || kind === 'collinear' || kind === 'equal' || kind === 'tangent') &&
    (e1.type === 'polyline' || e2.type === 'polyline') &&
    p1 &&
    p2
  ) {
    const i1 = e1.type === 'polyline' ? (closestPolylineEdgeIndices(e1, p1)?.[0] ?? 0) : 0;
    const i2 = e2.type === 'polyline' ? (closestPolylineEdgeIndices(e2, p2)?.[0] ?? 0) : 0;
    pointIndices = [i1, i2];
  }
  return {
    id: createId('con'),
    category: 'geometric',
    kind,
    entityIds: axisId ? [e1.id, e2.id, axisId] : [e1.id, e2.id],
    ...(pointIndices ? { pointIndices } : {}),
  };
}

function deriveDimPointIndices(
  kind: DimensionalConstraintKind,
  entities: readonly CadEntity[],
  clicks?: readonly Point2D[],
): number[] | undefined {
  if (!clicks || clicks.length === 0) return undefined;
  if (entities.length === 1) {
    const e = entities[0];
    if (e.type === 'polyline' && (kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist' || kind === 'angle')) {
      return closestPolylineEdgeIndices(e, clicks[0]);
    }
    return undefined;
  }
  if (entities.length === 2 && clicks.length >= 2) {
    if (kind === 'distance' || kind === 'horizontalDist' || kind === 'verticalDist') {
      const i1 = closestEndpointIndex(entities[0], clicks[0], true);
      const i2 = closestEndpointIndex(entities[1], clicks[1], true);
      if (i1 !== undefined && i2 !== undefined) return [i1, i2];
    } else if (kind === 'angle' && (entities[0].type === 'polyline' || entities[1].type === 'polyline')) {
      const i1 = entities[0].type === 'polyline' ? (closestPolylineEdgeIndices(entities[0], clicks[0])?.[0] ?? 0) : 0;
      const i2 = entities[1].type === 'polyline' ? (closestPolylineEdgeIndices(entities[1], clicks[1])?.[0] ?? 0) : 0;
      return [i1, i2];
    }
  }
  return undefined;
}

/** Resolve selected entities in user selection order (not document creation order!). */
function orderedSelectedEntities(doc: CadDocument, selectedIds: ReadonlySet<string>): CadEntity[] {
  if (selectedIds.size === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out: CadEntity[] = [];
  for (const id of selectedIds) {
    const e = byId.get(id);
    if (e && isEntityVisible(e, doc) && !isEntityLocked(e, doc)) out.push(e);
  }
  return out;
}

/**
 * Start any Free2dCad v3.0 command. Returns `null` if `cmd` is handled by core `commandRunner.ts`.
 */
export function tryStartV3Command(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  // Never mutate base-model constraints while active TRACE markup overlay is enabled
  if (
    doc.activeTraceId &&
    (DIRECT_GEOM_CONSTRAINT_NAMES.has(cmd) ||
      DIRECT_DIM_CONSTRAINT_NAMES.has(cmd) ||
      cmd === 'AUTOCONSTRAINT' ||
      cmd === 'DELCONSTRAINT' ||
      cmd === 'GEOMCONSTRAINT' ||
      cmd === 'DIMCONSTRAINT')
  ) {
    return {
      nextState: null,
      logs: [paramMsg('traceBlocked', { cmd })],
    };
  }

  // Direct interactive canvas geometric constraint commands (GCHORIZONTAL, GCPERPENDICULAR, etc.)
  const gcSpec = DIRECT_GEOM_CONSTRAINTS[cmd];
  if (gcSpec) {
    const orderedSel = orderedSelectedEntities(doc, selectedIds);
    if (gcSpec.arity === 1) {
      const compat = orderedSel.filter((e) => isEntityCompatibleForConstraint(gcSpec.kind, e, 0));
      if (compat.length >= 1) {
        const added: ParametricConstraint[] = compat.map((e) => buildGeomConstraintForSingle(gcSpec.kind, e));
        const res = applyDirectConstraintPatch(doc, added);
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: added }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, added).doc,
          pushUndo: true,
          logs: [paramMsg('pickApplied', { label: `${cmd}: ${constraintKindName(gcSpec.kind)}`, n: compat.length })],
        };
      }
    }
    if (gcSpec.arity === 2 && orderedSel.length === 2) {
      const [e1, e2] = orderedSel;
      if (
        isEntityCompatibleForConstraint(gcSpec.kind, e1, 0) &&
        isEntityCompatibleForConstraint(gcSpec.kind, e2, 1, [e1])
      ) {
        const c = buildGeomConstraintForPair(gcSpec.kind, e1, e2);
        const res = applyDirectConstraintPatch(doc, [c]);
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: [c] }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [paramMsg('pickApplied', { label: `${cmd}: ${constraintKindName(gcSpec.kind)}`, n: 2 })],
        };
      }
    }
    if (gcSpec.arity === 3 && orderedSel.length >= 2 && orderedSel.length <= 3) {
      const [e1, e2, axis] = orderedSel;
      const valid =
        isEntityCompatibleForConstraint('symmetric', e1, 0) &&
        isEntityCompatibleForConstraint('symmetric', e2, 1, [e1]) &&
        (!axis || isEntityCompatibleForConstraint('symmetric', axis, 2, [e1, e2]));
      if (valid) {
        const c = buildGeomConstraintForPair('symmetric', e1, e2, undefined, undefined, axis?.id);
        const res = applyDirectConstraintPatch(doc, [c]);
        if (res.rolledBack) {
          const resolve = conflictResolveState(cmd, doc, { constraints: [c] }, res.removableIds);
          return { nextState: resolve, logs: [`${cmd}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [paramMsg('gcApplied', { cmd, label: constraintKindName('symmetric') })],
        };
      }
    }
    return {
      nextState: {
        name: cmd,
        step: 0,
        mode: 'PICK',
        prompt:
          gcSpec.kind === 'fix'
            ? paramMsg('gcFixClick', { cmd })
            : gcSpec.arity === 1
            ? paramMsg('gcClickOne', { cmd, label: constraintKindName(gcSpec.kind) })
            : paramMsg('gcFirst', { cmd, label: constraintKindName(gcSpec.kind) }),
        options: [],
        points: [],
        entityIds: [],
        clickPoints: [],
      },
    };
  }

  // Direct interactive canvas dimensional constraint commands (DCDISTANCE, DCRADIUS, DCANGLE, etc.)
  const dcSpec = DIRECT_DIM_CONSTRAINTS[cmd];
  if (dcSpec) {
    const prec = doc.settings.precision;
    const orderedSel = orderedSelectedEntities(doc, selectedIds);
    const validPreSel =
      (dcSpec.allowTwo ? orderedSel.length >= 1 && orderedSel.length <= 2 : orderedSel.length === 1) &&
      orderedSel.every((e, idx) => isEntityCompatibleForConstraint(dcSpec.kind, e, idx, orderedSel.slice(0, idx)));
    if (validPreSel) {
      const measured = measureConstraintDefaultValue(dcSpec.kind, orderedSel);
      if (measured !== null && Number.isFinite(measured)) {
        return {
          nextState: {
            name: cmd,
            step: 2,
            mode: 'VALUE',
            entityIds: orderedSel.map((e) => e.id),
            numbers: [measured],
            points: [],
            prompt: paramMsg('dcValue', { cmd, label: constraintKindName(dcSpec.kind), val: measured.toFixed(prec) }),
            options: [{ label: paramMsg('lockChip', { val: measured.toFixed(prec) }), keyword: exactValueText(measured) }],
          },
        };
      }
    }
    return {
      nextState: {
        name: cmd,
        step: 0,
        mode: 'PICK',
        prompt: dcSpec.allowTwo
          ? paramMsg('dcFirst', { cmd, label: constraintKindName(dcSpec.kind) })
          : paramMsg('dcCircle', { cmd, label: constraintKindName(dcSpec.kind) }),
        options: [],
        points: [],
        entityIds: [],
        clickPoints: [],
      },
    };
  }

  switch (cmd) {
    // --- DIALOG OPENERS ---
    case 'PARAMETERS':
      return { nextState: null, openDialog: 'parameters', logs: [paramMsg('openedParams')] };
    case 'GEOMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'geom', logs: [paramMsg('openedGeomBuilder')] };
    case 'DIMCONSTRAINT':
      return { nextState: null, openDialog: 'constraints', dialogTab: 'dim', logs: [paramMsg('openedDimBuilder')] };
    case 'APPLOAD':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'lisp', logs: ['APPLOAD: Opened CAD LISP Console.'] };
    case 'SCRIPT':
      return { nextState: null, openDialog: 'scripting', dialogTab: 'scr', logs: ['SCRIPT: Opened .SCR Batch Script Runner.'] };
    case 'DWGCOMPARE':
      return { nextState: null, openDialog: 'compare', logs: ['DWGCOMPARE: Opened Visual Revision Compare tool.'] };
    case 'COUNT':
      return { nextState: null, openDialog: 'count', logs: ['COUNT: Opened Automated Object & Block Counter.'] };
    case 'DATAEXTRACTION':
      return { nextState: null, openDialog: 'extract', logs: ['DATAEXTRACTION: Opened BOM / CSV Data Extraction Wizard.'] };
    case 'TOOLPALETTES':
      return { nextState: null, openDialog: 'palettes', logs: ['TOOLPALETTES: Opened 2D CAD Symbol & Dynamic Block Library.'] };
    case 'TOLERANCE':
      return { nextState: null, openDialog: 'tolerance', logs: ['TOLERANCE: Opened ISO/ASME GD&T Feature Control Frame Builder.'] };
    case 'STYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'text', logs: ['STYLE: Opened Text Styles Manager.'] };
    case 'DIMSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'dim', logs: ['DIMSTYLE: Opened Dimension Styles Manager.'] };
    case 'LAYERSTATE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'states', logs: ['LAYERSTATE: Opened Layer States Manager.'] };
    case 'PLOTSTYLE':
      return { nextState: null, openDialog: 'styles', dialogTab: 'ctb', logs: ['PLOTSTYLE: Opened CTB Plot Styles Manager.'] };
    case 'XREF':
      return { nextState: null, openDialog: 'xref', logs: ['XREF: Opened External References Manager.'] };
    case 'TRACE':
      return { nextState: null, openDialog: 'trace', logs: ['TRACE: Opened Non-Destructive Review Trace Manager.'] };
    case 'LAYOUT':
    case 'MVIEW':
    case 'PAGESETUP':
    case 'PUBLISH':
      return { nextState: null, openDialog: 'layouts', logs: [`${cmd}: Opened Layouts, MVIEW Viewports & Multi-Sheet Publish Manager.`] };
    case 'SPELL':
      return { nextState: null, openDialog: 'spell', logs: ['SPELL: Opened Drawing Spell Checker.'] };
    case 'ALIASEDIT':
      return { nextState: null, openDialog: 'aliases', logs: ['ALIASEDIT: Opened Custom Command Alias Editor.'] };
    case 'FIELD':
      return { nextState: null, openDialog: 'field', logs: ['FIELD: Opened Dynamic CAD Field Inserter.'] };
    case 'ATTDEF':
    case 'ATTEDIT':
      return { nextState: null, openDialog: 'attributes', logs: [`${cmd}: Opened Block Attribute Manager (ATTDEF / BATTMAN / ATTEDIT).`] };

    // --- SPECIAL APP ACTIONS ---
    case 'PDFIMPORT':
      return { nextState: null, exportAction: 'pdfImport', logs: ['PDFIMPORT: Choose a vector PDF file to import into editable 2D CAD entities...'] };
    case 'XATTACH':
      return { nextState: null, exportAction: 'xrefAttach', logs: ['XATTACH: Choose a .dwg, .dxf, or .f2d file to attach as External Reference...'] };
    case 'ETRANSMIT':
      return { nextState: null, exportAction: 'etransmit', logs: ['ETRANSMIT: Packaging DWG + DXF + F2D + assets into ZIP archive...'] };
    case 'WBLOCK':
      return { nextState: null, exportAction: 'wblock', logs: ['WBLOCK: Exporting selection/block to standalone .dwg file...'] };
    case 'TEMPLATE':
      return { nextState: null, exportAction: 'saveTemplate', logs: ['TEMPLATE: Saving layers, styles & blocks as .dwt drawing template...'] };
    case 'OOPS':
      return { nextState: null, exportAction: 'oops' };
    case 'MEASUREGEOM':
      return { nextState: null, exportAction: 'toggleQuickMeasure' };
    case 'LAYUNISO':
      return { nextState: null, exportAction: 'layUniso' };

    // --- IMMEDIATE SPACE / VIEW / SETTING COMMANDS ---
    case 'MSPACE':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: 'model' }),
        logs: ['MSPACE: Switched to Model Space.'],
      };
    case 'PSPACE':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, activeSpace: d.layouts[0]?.id ?? 'model' }),
        logs: [`PSPACE: Switched to Paper Space (${doc.layouts[0]?.name ?? 'Layout 1'}).`],
      };
    case 'ISOPLANE': {
      const order: Array<'left' | 'top' | 'right'> = ['top', 'right', 'left'];
      const cur = doc.settings.isoplane ?? 'top';
      const nextIso = doc.settings.isometricSnap ? order[(order.indexOf(cur) + 1) % 3] : 'top';
      const enable = !(doc.settings.isometricSnap && cur === 'left');
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          settings: { ...d.settings, isometricSnap: enable, isoplane: nextIso },
        }),
        logs: [
          enable
            ? `ISOPLANE: Isometric drafting ON — ${nextIso.toUpperCase()} plane (lines snap to 30°/90°/150°). Turn ORTHO on (F8) to lock lines to this plane; click Iso again to switch plane (Top → Right → Left → off).`
            : 'ISOPLANE: Isometric drafting OFF (back to the normal square grid).',
        ],
      };
    }
    case 'VPORTS': {
      const modes: Array<'single' | '2v' | '2h' | '4'> = ['single', '2v', '2h', '4'];
      const cur = doc.tiledVports ?? 'single';
      const next = modes[(modes.indexOf(cur) + 1) % modes.length];
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, tiledVports: next }),
        logs: [
          next === 'single'
            ? 'VPORTS: Split view OFF — one view of the drawing.'
            : `VPORTS: Split view ${next === '4' ? '4 panes' : next === '2v' ? '2 panes side by side' : '2 panes stacked'} — VP1 Main (where you draw), VP2 Whole drawing${next === '4' ? ', VP3 Zoom 2×, VP4 Around 0,0' : ''}. Click a pane to work in it; click Split View again to change layout.`,
        ],
      };
    }
    case 'CANNOSCALE': {
      const scales = [1, 10, 20, 50, 100];
      const cur = doc.settings.annotativeScale ?? 1;
      const next = scales[(scales.indexOf(cur) + 1) % scales.length];
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, annotativeScale: next } }),
        logs: [`CANNOSCALE: Annotative scale set to 1:${next}.`],
      };
    }
    case 'CETRANSPARENCY':
      return {
        nextState: {
          name: 'CETRANSPARENCY',
          step: 0,
          prompt: `Enter default transparency 0–90% (current ${Math.round((doc.settings.defaultTransparency ?? 0) * 100)}%):`,
          options: [
            { label: '0% (Opaque)', keyword: '0' },
            { label: '30%', keyword: '30' },
            { label: '50%', keyword: '50' },
            { label: '70%', keyword: '70' },
          ],
          points: [],
        },
      };

    // --- IMMEDIATE ONE-CLICK DOCUMENT / SELECTION OPERATIONS ---
    case 'AUDIT': {
      const res = auditAndRecoverDocument(doc, true);
      return {
        nextState: null,
        executed: true,
        docPatch: res.errorsFixed > 0 ? () => res.doc : undefined,
        pushUndo: res.errorsFixed > 0,
        logs: [
          `AUDIT: Checked ${doc.entities.length} objects — ${res.errorsFound} error(s) found, ${res.errorsFixed} repaired.`,
          ...res.issues.slice(0, 6),
        ],
      };
    }
    case 'FLATTEN': {
      const flat = flattenDocument2D(doc);
      return {
        nextState: null,
        docPatch: () => flat,
        pushUndo: true,
        logs: [`FLATTEN: Normalized ${flat.entities.length} objects to clean 2D Z=0 plane.`],
      };
    }
    case 'ATTSYNC': {
      let nextDoc = doc;
      const names = Object.keys(doc.blocks);
      for (const n of names) nextDoc = syncBlockAttributes(nextDoc, n);
      return {
        nextState: null,
        docPatch: () => nextDoc,
        pushUndo: true,
        logs: [`ATTSYNC: Synchronized attributes across ${names.length} block definition(s).`],
      };
    }
    case 'LAYTHW':
      return {
        nextState: null,
        docPatch: (d) => layerThawAll(d),
        pushUndo: true,
        logs: ['LAYTHW: All frozen layers thawed.'],
      };
    case 'LAYFRZ':
    case 'LAYMCUR':
    case 'LAYMRG':
    case 'LAYDEL': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: [`${cmd}: Select an object on the target layer first.`] };
      }
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null };
      if (cmd === 'LAYFRZ') {
        return {
          nextState: null,
          docPatch: (d) => layerFreezeByEntity(d, ent.layer),
          pushUndo: true,
          selection: new Set(),
          logs: [`LAYFRZ: Froze layer "${ent.layer}".`],
        };
      }
      if (cmd === 'LAYMCUR') {
        return {
          nextState: null,
          docPatch: (d) => layerMakeCurrent(d, ent.layer),
          logs: [`LAYMCUR: Current layer set to "${ent.layer}".`],
        };
      }
      if (cmd === 'LAYMRG') {
        if (ent.layer === doc.currentLayer) {
          return { nextState: null, logs: ['LAYMRG: Selected object is already on the current layer. Switch current layer to the destination layer first.'] };
        }
        return {
          nextState: null,
          docPatch: (d) => layerMerge(d, ent.layer, d.currentLayer),
          pushUndo: true,
          logs: [`LAYMRG: Merged layer "${ent.layer}" into "${doc.currentLayer}".`],
        };
      }
      if (ent.layer === '0') {
        return { nextState: null, logs: ['LAYDEL: Layer "0" cannot be deleted.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => layerDeleteForce(d, ent.layer),
        pushUndo: true,
        selection: new Set(),
        logs: [`LAYDEL: Deleted layer "${ent.layer}" and all entities on it.`],
      };
    }
    case 'SELECTSIMILAR': {
      if (selectedIds.size === 0) {
        return { nextState: null, logs: ['SELECTSIMILAR: Select at least one seed object first.'] };
      }
      const nextSel = selectSimilarEntities(doc, selectedIds, { matchLayer: true });
      return {
        nextState: null,
        selection: nextSel,
        logs: [`SELECTSIMILAR: Selected ${nextSel.size} matching object(s).`],
      };
    }
    case 'AUTOCONSTRAINT': {
      const targetIds =
        selectedIds.size > 0 ? [...selectedIds] : doc.entities.filter((e) => isEntityVisible(e, doc)).map((e) => e.id);
      const plan = planMinimalAutoConstraints(doc, targetIds);
      const floatingNote =
        plan.floatingRoundIds.length > 0
          ? ' ' + paramMsg('autoFloatingRounds', { n: plan.floatingRoundIds.length })
          : '';
      if (plan.candidates.length === 0) {
        return { nextState: null, logs: [`AUTOCONSTRAINT: ${paramMsg('autoNone')}${floatingNote}`] };
      }
      const res = applyAutoConstraintsFast(doc, plan.candidates);
      const budgetNote =
        res.skippedByBudget > 0 ? paramMsg('budgetSkipped', { n: res.skippedByBudget }) : '';
      if (res.acceptedCount === 0) {
        return {
          nextState: null,
          logs: [`AUTOCONSTRAINT: ${paramMsg('autoConflict')}${budgetNote}`],
        };
      }
      const skippedImplied = Math.max(0, plan.rawCount - plan.candidates.length);
      return {
        nextState: null,
        docPatch: (d) => (d === doc ? res.doc : applyAutoConstraintsFast(d, plan.candidates).doc),
        pushUndo: true,
        logs: [
          `AUTOCONSTRAINT: ${paramMsg('autoApplied', { n: res.acceptedCount, implied: skippedImplied })}${budgetNote}${floatingNote}`,
        ],
      };
    }
    case 'DELCONSTRAINT': {
      const total = doc.constraints?.length ?? 0;
      if (total === 0) return { nextState: null, logs: [paramMsg('delNothing')] };
      if (selectedIds.size > 0) {
        const ids = [...selectedIds];
        const removed = deleteConstraintsForEntities(doc, ids);
        const n = total - (removed.constraints?.length ?? 0);
        if (n === 0) return { nextState: null, logs: [paramMsg('delNone')] };
        // Several preselected objects can be a left-over selection (e.g. from DOF Check): confirm first. One object
        // the user just marked runs directly (noun-first) and is one Ctrl+Z away.
        if (ids.length > 1 && n > 1) {
          const da = paramLang() === 'da';
          return {
            nextState: {
              name: 'DELCONSTRAINT',
              step: 2,
              mode: 'CONFIRM',
              prompt: paramMsg('delSomeConfirm', { n, m: ids.length }),
              options: [
                { label: da ? `Ja, slet ${n}` : `Yes, delete ${n}`, keyword: 'YES' },
                { label: da ? 'Vælg selv…' : 'Pick objects…', keyword: 'PICK' },
                { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
              ],
              points: [],
              entityIds: ids,
            },
          };
        }
        return {
          nextState: null,
          docPatch: (d) => deleteConstraintsForEntities(d, ids),
          preSolved: true, // removing rules never moves anything
          pushUndo: true,
          logs: [paramMsg('delSome', { n, m: ids.length })],
        };
      }
      // Verb-first: never wipe everything silently — ask for objects, or an explicit ALL + confirmation.
      return { nextState: delConstraintPickState(total) };
    }
    case 'REVERSE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['REVERSE: Select line(s), arc(s), polyline(s), or spline(s) first.'] };
      const applyReverse = (d: CadDocument): { doc: CadDocument; count: number; skippedFix: number } => {
        const fixedIds = new Set(
          (d.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds),
        );
        const reversedBefore: CadEntity[] = [];
        let skippedFix = 0;
        const nextEntities = d.entities.map((e) => {
          if (!selectedIds.has(e.id) || isEntityLocked(e, d)) return e;
          if (fixedIds.has(e.id)) {
            skippedFix++;
            return e;
          }
          if (e.type === 'line') {
            reversedBefore.push(e);
            return { ...e, p1: e.p2, p2: e.p1 };
          }
          if (e.type === 'arc') {
            reversedBefore.push(e);
            return { ...e, startAngle: e.endAngle, endAngle: e.startAngle, clockwise: !e.clockwise };
          }
          if (e.type === 'polyline') {
            reversedBefore.push(e);
            return { ...e, vertices: reversePolylineVertices(e.vertices, e.closed) };
          }
          if (e.type === 'spline') {
            reversedBefore.push(e);
            return { ...e, points: reversePoints(e.points) };
          }
          return e;
        });
        if (reversedBefore.length === 0) return { doc: d, count: 0, skippedFix };
        const remapped = remapConstraintsAfterReverse({ ...d, entities: nextEntities }, reversedBefore);
        return { doc: remapped, count: reversedBefore.length, skippedFix };
      };
      const preview = applyReverse(doc);
      return {
        nextState: null,
        docPatch: preview.count > 0 ? (d) => applyReverse(d).doc : undefined,
        pushUndo: preview.count > 0,
        logs: [
          preview.count > 0
            ? `REVERSE: Reversed direction on ${preview.count} object(s)${preview.skippedFix > 0 ? ` (${preview.skippedFix} fixed skipped)` : ''}.`
            : preview.skippedFix > 0
              ? 'REVERSE: Parametric FIX constraint prevents reversing anchored object(s).'
              : 'REVERSE: No reversible unlocked object(s) selected.',
        ],
      };
    }
    case 'SPLINEDIT': {
      const sp = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'spline');
      if (!sp || sp.type !== 'spline') {
        return { nextState: null, logs: ['SPLINEDIT: Select a Spline first.'] };
      }
      return {
        nextState: {
          name: 'SPLINEDIT',
          step: 0,
          prompt: `SPLINEDIT (${sp.mode === 'cv' ? 'CV' : 'Fit'}, ${sp.closed ? 'Closed' : 'Open'}): Choose [CV/Fit/Close/Reverse]:`,
          options: [
            { label: 'NURBS CV Mode', keyword: 'CV' },
            { label: 'Fit Mode', keyword: 'FIT' },
            { label: sp.closed ? 'Open' : 'Close', keyword: 'CLOSE' },
            { label: 'Reverse', keyword: 'REVERSE' },
          ],
          points: [],
          entityIds: [sp.id],
        },
      };
    }
    case 'REGION': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['REGION: Select closed polyline(s) or circle(s) to convert into 2D Region(s).'] };
      const created: RegionEntity[] = [];
      const rmIds = new Set<string>();
      for (const e of doc.entities) {
        if (!selectedIds.has(e.id) || isEntityLocked(e, doc)) continue;
        const loops = entityToClosedLoops(e);
        if (loops && e.type !== 'region') {
          rmIds.add(e.id);
          created.push({
            ...makeBaseProps(doc),
            layer: e.layer,
            color: e.color,
            type: 'region',
            loops,
            fillOpacity: 0.16,
          });
        }
      }
      if (created.length === 0) {
        return { nextState: null, logs: ['REGION: No closed shapes found in selection.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rmIds.has(e.id)), ...created] }),
        pushUndo: true,
        selection: new Set(created.map((r) => r.id)),
        logs: [`REGION: Created ${created.length} 2D Region(s) ready for UNION / SUBTRACT / INTERSECT.`],
      };
    }
    case 'UNION':
    case 'SUBTRACT':
    case 'INTERSECT': {
      // Preserve explicit selection order (critical for SUBTRACT: first selected = base, rest = cutters!)
      const byId = new Map(doc.entities.map((e) => [e.id, e]));
      const sel = Array.from(selectedIds)
        .map((id) => byId.get(id))
        .filter((e): e is CadEntity => !!e && !isEntityLocked(e, doc));
      const loopEntities = sel
        .map((e) => ({ entity: e, loops: entityToClosedLoops(e) }))
        .filter((x): x is { entity: CadEntity; loops: Point2D[][] } => x.loops !== null);
      if (loopEntities.length < 2) {
        return {
          nextState: null,
          logs: [`${cmd}: Select at least 2 closed Regions, Polylines, or Circles first (for SUBTRACT, select the base shape first, then Shift-select cutters).`],
        };
      }
      const op: BooleanOp = cmd === 'UNION' ? 'union' : cmd === 'SUBTRACT' ? 'subtract' : 'intersect';
      let resultLoops = loopEntities[0].loops;
      for (let i = 1; i < loopEntities.length; i++) {
        resultLoops = booleanLoops2D(resultLoops, loopEntities[i].loops, op);
      }
      const rmIds = new Set(loopEntities.map((x) => x.entity.id));
      if (resultLoops.length === 0) {
        return { nextState: null, logs: [`${cmd}: Boolean result is empty (disjoint or fully erased).`] };
      }
      const reg: RegionEntity = {
        ...makeBaseProps(doc),
        layer: loopEntities[0].entity.layer,
        color: loopEntities[0].entity.color,
        type: 'region',
        loops: resultLoops,
        fillOpacity: 0.18,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rmIds.has(e.id)), reg] }),
        pushUndo: true,
        selection: new Set([reg.id]),
        logs: [
          `${cmd}: Boolean ${op} succeeded (${resultLoops.length} loop(s), area ${polygonBooleanArea(resultLoops).toFixed(2)}).`,
        ],
      };
    }
    case 'TXTEXP': {
      const targets = doc.entities.filter(
        (e) => selectedIds.has(e.id) && (e.type === 'text' || e.type === 'mtext') && !isEntityLocked(e, doc),
      );
      if (targets.length === 0) return { nextState: null, logs: ['TXTEXP: Select TEXT or MTEXT objects first.'] };
      const strokes: CadEntity[] = [];
      const rm = new Set<string>();
      for (const t of targets) {
        if (t.type === 'text' || t.type === 'mtext') {
          rm.add(t.id);
          strokes.push(...explodeTextToPolylines(t));
        }
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...strokes] }),
        pushUndo: true,
        selection: new Set(strokes.map((s) => s.id)),
        logs: [
          `TXTEXP: Turned ${targets.length} text object(s) into ${strokes.length} single-stroke lines (simple engraving font — the look differs from the original font).`,
          ...(() => {
            const missing = missingStrokeGlyphs(targets.map((t) => (t.type === 'text' || t.type === 'mtext' ? t.text : '')).join(''));
            return missing.length > 0
              ? [`TXTEXP: No stroke shape for ${missing.map((m) => `"${m}"`).join(', ')} — drawn as a crossed box. Check before engraving.`]
              : [];
          })(),
        ],
      };
    }
    case 'BURST': {
      const inserts = doc.entities.filter(
        (e) => selectedIds.has(e.id) && e.type === 'insert' && !isEntityLocked(e, doc),
      );
      if (inserts.length === 0) return { nextState: null, logs: ['BURST: Select one or more Block Inserts first.'] };
      const added: CadEntity[] = [];
      const rm = new Set<string>();
      for (const ins of inserts) {
        if (ins.type === 'insert') {
          rm.add(ins.id);
          added.push(...burstBlockInsert(ins, doc));
        }
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => !rm.has(e.id)), ...added] }),
        pushUndo: true,
        selection: new Set(added.filter((a) => isEntityVisible(a, doc)).map((a) => a.id)),
        logs: [`BURST: Burst ${inserts.length} block(s) into ${added.length} objects preserving attribute text.`],
      };
    }
    case 'TCASE': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['TCASE: Select TEXT, MTEXT, LEADER, ARCTEXT, or TABLE objects first.'] };
      return {
        nextState: {
          name: 'TCASE',
          step: 0,
          prompt: 'TCASE: Choose case transformation [Upper/Lower/Title/Sentence/Toggle]:',
          options: [
            { label: 'UPPERCASE', keyword: 'UPPER' },
            { label: 'lowercase', keyword: 'LOWER' },
            { label: 'Title Case', keyword: 'TITLE' },
            { label: 'Sentence case', keyword: 'SENTENCE' },
            { label: 'tOGGLE', keyword: 'TOGGLE' },
          ],
          points: [],
          entityIds: [...selectedIds],
        },
      };
    }
    case 'ARCTEXT': {
      const arc = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'arc');
      if (!arc || arc.type !== 'arc') {
        return { nextState: null, logs: ['ARCTEXT: Select an Arc first, then run ARCTEXT.'] };
      }
      return {
        nextState: {
          name: 'ARCTEXT',
          step: 0,
          prompt: 'ARCTEXT: Type text to place along the selected arc:',
          options: [],
          points: [],
          entityIds: [arc.id],
        },
        expectText: true,
      };
    }
    case 'SUPERHATCH': {
      const blkNames = Object.keys(doc.blocks);
      const boundary = doc.entities.find((e) => selectedIds.has(e.id) && entityToClosedLoops(e) !== null);
      if (blkNames.length === 0 || !boundary) {
        return { nextState: null, logs: ['SUPERHATCH: Requires at least 1 Block in the drawing and 1 selected closed boundary.'] };
      }
      return {
        nextState: {
          name: 'SUPERHATCH',
          step: 0,
          prompt: `SUPERHATCH Choose block to tile [${blkNames.slice(0, 6).join('/')}]:`,
          options: blkNames.slice(0, 6).map((b) => ({ label: b, keyword: b })),
          points: [],
          entityIds: [boundary.id],
          mode: blkNames[0],
        },
        expectText: true,
      };
    }
    case 'NCOPY': {
      const parent = doc.entities.find(
        (e) => selectedIds.has(e.id) && (e.type === 'insert' || e.type === 'xref'),
      );
      if (!parent || (parent.type !== 'insert' && parent.type !== 'xref')) {
        return { nextState: null, logs: ['NCOPY: Select a Block Insert or Xref first.'] };
      }
      let worldChildren: CadEntity[];
      if (parent.type === 'insert') {
        worldChildren = resolveDynamicInsertEntities(parent, doc, { applyLayerVisibility: false });
      } else {
        const m = matBlockTransform(parent.position, parent.rotation, parent.scaleX, parent.scaleY, { x: 0, y: 0 });
        worldChildren = parent.entities.map((c) => transformEntityByMatrix(c, m));
      }
      if (parent.clipPolygon && parent.clipPolygon.length >= 3) {
        worldChildren = clipEntitiesToPolygon(worldChildren, parent.clipPolygon, doc);
      }
      worldChildren = worldChildren.map((c) => cloneEntity(c, true));
      if (worldChildren.length === 0) return { nextState: null, logs: ['NCOPY: No nested geometry found.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...worldChildren] }),
        pushUndo: true,
        selection: new Set(worldChildren.filter((c) => isEntityVisible(c, doc)).map((c) => c.id)),
        logs: [`NCOPY: Copied ${worldChildren.length} nested object(s) in world coordinates into main drawing.`],
      };
    }
    case 'XBIND': {
      const xr = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'xref');
      if (!xr) return { nextState: null, logs: ['XBIND: Select an Xref object first.'] };
      return {
        nextState: null,
        docPatch: (d) => bindXrefIntoDocument(d, xr.id, 'bind'),
        pushUndo: true,
        selection: new Set(),
        logs: [`XBIND: Bound Xref "${xr.type === 'xref' ? xr.name : ''}" permanently as a Block (clipping preserved).`],
      };
    }
    case 'QDIM': {
      if (selectedIds.size === 0) return { nextState: null, logs: ['QDIM: Select geometry objects first.'] };
      const dims = createQuickDimensions(doc, [...selectedIds], doc.dimStyle.textHeight * 3, 'horizontal').map((dim) =>
        bindDimensionAssociations({ ...dim, ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}) }, doc, 1e-2),
      );
      if (dims.length === 0) return { nextState: null, logs: ['QDIM: Need at least 2 distinct X positions in selection.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...dims] }),
        pushUndo: true,
        logs: [`QDIM: Created ${dims.length} chained associative horizontal dimension(s).`],
      };
    }
    case 'DIMSPACE': {
      const dims = doc.entities.filter((e) => selectedIds.has(e.id) && e.type === 'dimension').map((e) => e.id);
      if (dims.length < 2) return { nextState: null, logs: ['DIMSPACE: Select 2 or more dimensions first.'] };
      return {
        nextState: null,
        docPatch: (d) => spaceDimensionsEvenly(d, dims, d.dimStyle.textHeight * 2.5),
        pushUndo: true,
        logs: [`DIMSPACE: Evenly spaced ${dims.length} dimensions.`],
      };
    }
    case 'DIMINSPECT': {
      const dim = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'dimension');
      if (!dim) return { nextState: null, logs: ['DIMINSPECT: Select a dimension first.'] };
      return {
        nextState: null,
        docPatch: (d) => setDimensionInspection(d, dim.id, { shape: 'round', label: 'INSP', rate: '100%' }),
        pushUndo: true,
        logs: ['DIMINSPECT: Added 100% inspection capsule to dimension.'],
      };
    }
    case 'MLEADERALIGN': {
      const leaders = doc.entities.filter((e): e is Extract<CadEntity, { type: 'leader' }> => selectedIds.has(e.id) && e.type === 'leader');
      if (leaders.length < 2) return { nextState: null, logs: ['MLEADERALIGN: Select 2 or more Leaders first.'] };
      const firstPts = leaders[0].points;
      const alignX = firstPts.length > 0 ? firstPts[firstPts.length - 1].x : 0;
      const leaderIds = leaders.map((e) => e.id);
      return {
        nextState: null,
        docPatch: (d) => alignMultileaders(d, leaderIds, alignX),
        pushUndo: true,
        logs: [`MLEADERALIGN: Aligned ${leaderIds.length} leaders cleanly to X=${alignX.toFixed(1)}.`],
      };
    }
    case 'GOTOURL': {
      const ent = doc.entities.find((e) => selectedIds.has(e.id));
      if (!ent) return { nextState: null, logs: ['GOTOURL: Select an object first.'] };
      return {
        nextState: {
          name: 'GOTOURL',
          step: 0,
          prompt: `GOTOURL: Enter hyperlink URL for selected object (current: ${ent.url ?? 'none'}):`,
          options: [],
          points: [],
          entityIds: [ent.id],
        },
        expectText: true,
      };
    }

    // --- MULTI-STEP INTERACTIVE CANVAS COMMANDS ---
    case 'GRADIENT':
      return {
        nextState: {
          name: 'GRADIENT',
          step: 0,
          prompt: 'GRADIENT: Click inside a closed area (or choose style [Linear/Radial/Cylindrical]):',
          options: [
            { label: 'Linear', keyword: 'LINEAR' },
            { label: 'Radial', keyword: 'RADIAL' },
            { label: 'Cylindrical', keyword: 'CYLINDRICAL' },
          ],
          points: [],
          mode: 'linear',
        },
      };
    case 'HELIX':
      return {
        nextState: {
          name: 'HELIX',
          step: 0,
          prompt: 'HELIX (2D Spiral): Specify center point:',
          options: [],
          points: [],
        },
      };
    case 'SKETCH':
      return {
        nextState: {
          name: 'SKETCH',
          step: 0,
          prompt: 'SKETCH: Pick points to sketch freehand polyline (Enter to finish):',
          options: [{ label: 'Finish', keyword: 'DONE' }],
          points: [],
        },
      };
    case 'SPLINECV':
      return {
        nextState: {
          name: 'SPLINECV',
          step: 0,
          prompt: 'SPLINECV (NURBS Control Vertices): Specify first control vertex:',
          options: [{ label: 'Close', keyword: 'C' }],
          points: [],
        },
      };
    case 'ELLIPSEARC':
      return {
        nextState: {
          name: 'ELLIPSEARC',
          step: 0,
          prompt: 'ELLIPSEARC: Specify center of elliptical arc:',
          options: [],
          points: [],
        },
      };
    case 'BLEND':
      return {
        nextState: {
          name: 'BLEND',
          step: 0,
          prompt: 'BLEND: Pick first open curve near endpoint to blend:',
          options: [],
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };
    case 'BREAKATPOINT':
      return {
        nextState: {
          name: 'BREAKATPOINT',
          step: 0,
          prompt: 'BREAKATPOINT: Pick object and split point:',
          options: [],
          points: [],
        },
      };
    case 'DIMJOGGED':
      return {
        nextState: {
          name: 'DIMJOGGED',
          step: 0,
          prompt: 'DIMJOGGED: Pick a Circle or Arc:',
          options: [],
          points: [],
          entityIds: [],
        },
      };
    case 'DIMBREAK':
      return {
        nextState: {
          name: 'DIMBREAK',
          step: 0,
          prompt: 'DIMBREAK: Click on a dimension line where you want a visual break gap:',
          options: [],
          points: [],
        },
      };
    case 'XCLIP':
    case 'IMAGECLIP': {
      const target = doc.entities.find(
        (e) => selectedIds.has(e.id) && (e.type === 'xref' || e.type === 'image'),
      );
      if (!target) {
        return { nextState: null, logs: [`${cmd}: Select an Xref or Image first.`] };
      }
      return {
        nextState: {
          name: cmd,
          step: 0,
          prompt: `${cmd}: Pick first corner of clip boundary (or [Off] to remove clip):`,
          options: [{ label: 'Off (Unclip)', keyword: 'OFF' }],
          points: [],
          entityIds: [target.id],
        },
      };
    }
    case 'LASSO':
      return {
        nextState: {
          name: 'LASSO',
          step: 0,
          mode: 'crossing',
          prompt: 'LASSO (Crossing): Click vertices of selection lasso or [Window/Crossing] (Enter to apply):',
          options: [
            { label: 'Window', keyword: 'WINDOW' },
            { label: 'Crossing', keyword: 'CROSSING' },
            { label: 'Apply Selection', keyword: 'DONE' },
          ],
          points: [],
        },
      };
    case 'FENCE':
      return {
        nextState: {
          name: 'FENCE',
          step: 0,
          prompt: 'FENCE: Click vertices of selection fence (Enter to apply):',
          options: [{ label: 'Apply Selection', keyword: 'DONE' }],
          points: [],
        },
      };

    default:
      return null;
  }
}

export function tryHandleV3CommandPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  switch (state.name) {
    case 'DELCONSTRAINT': {
      if (state.step !== 0) return { nextState: state };
      const constrained = new Set((doc.constraints ?? []).flatMap((c) => c.entityIds));
      const hit = pickBestEntity(doc, pt, pickTol, (e) => constrained.has(e.id));
      if (!hit) {
        return {
          nextState: state,
          logs: [paramLang() === 'da' ? 'DELCONSTRAINT: Klik på et objekt med bindinger.' : 'DELCONSTRAINT: Click an object that has constraints.'],
        };
      }
      const cur = new Set(state.entityIds ?? []);
      if (cur.has(hit.id)) cur.delete(hit.id);
      else cur.add(hit.id);
      const ids = [...cur];
      const pickedSet = new Set(ids);
      const affected = (doc.constraints ?? []).filter((c) => c.entityIds.some((id) => pickedSet.has(id))).length;
      return { nextState: delConstraintPickState(doc.constraints?.length ?? 0, ids, affected), selection: pickedSet };
    }
    case 'GRADIENT': {
      const loops = detectEnclosedLoops(doc, pt);
      if (!loops) return { nextState: state, logs: ['GRADIENT: No closed boundary found at that point.'] };
      const style = (state.mode as GradientEntity['gradientStyle']) || 'linear';
      const ent: GradientEntity = {
        ...makeBaseProps(doc),
        layer: doc.layers.some((l) => l.name === 'HATCH') ? 'HATCH' : doc.currentLayer,
        type: 'gradient',
        loops,
        color1: '#0ea5e9',
        color2: '#1e3a8a',
        gradientStyle: style,
        angle: 45,
        opacity: 0.65,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`GRADIENT: Created ${style} gradient fill.`],
      };
    }

    case 'HELIX': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: 'HELIX: Specify base (start) radius point:' },
        };
      }
      if (state.step === 1) {
        const r1 = Math.max(1, dist(state.points[0], pt));
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, pt],
            numbers: [r1],
            prompt: `HELIX (R1=${r1.toFixed(1)}): Specify outer (top) radius point:`,
          },
        };
      }
      const r1 = state.numbers?.[0] ?? 10;
      const r2 = Math.max(1, dist(state.points[0], pt));
      const spiralPts = generateHelix2D(state.points[0], r1, r2, 3, true, 32);
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'polyline',
        vertices: spiralPts.map((p) => ({ x: p.x, y: p.y })),
        closed: false,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`HELIX: Created 3-turn 2D spiral (R1=${r1.toFixed(1)}, R2=${r2.toFixed(1)}).`],
      };
    }

    case 'SKETCH':
    case 'SPLINECV':
    case 'LASSO':
    case 'FENCE':
      return {
        nextState: {
          ...state,
          points: [...state.points, pt],
          basePoint: pt,
          prompt: `${state.name}: ${state.points.length + 1} point(s) — pick next point or press Enter:`,
        },
      };

    case 'ELLIPSEARC': {
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: 'ELLIPSEARC: Specify major axis endpoint:' } };
      }
      if (state.step === 1) {
        return { nextState: { ...state, step: 2, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify minor axis radius point:' } };
      }
      if (state.step === 2) {
        return { nextState: { ...state, step: 3, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify start angle point:' } };
      }
      if (state.step === 3) {
        return { nextState: { ...state, step: 4, points: [...state.points, pt], prompt: 'ELLIPSEARC: Specify end angle point:' } };
      }
      const [c, majPt, minPt, sPt] = state.points;
      const rx = Math.max(1, dist(c, majPt));
      const ry = Math.max(1, dist(c, minPt));
      const rot = angleBetweenPoints(c, majPt);
      const a1 = angleBetweenPoints(c, sPt) - rot;
      const a2 = angleBetweenPoints(c, pt) - rot;
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'ellipse',
        center: c,
        rx,
        ry,
        rotation: rot,
        startAngle: a1,
        endAngle: a2,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['ELLIPSEARC: Created elliptical arc.'],
      };
    }

    case 'BLEND': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc))
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 2) return { nextState: state, logs: ['BLEND: No curve found at click point.'] };
      if (state.step === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            clickPoints: [pt],
            prompt: 'BLEND: Pick second open curve near endpoint to blend:',
          },
        };
      }
      const first = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      if (!first) return { nextState: null };
      const g1 = getEndpointAndTangent(first, state.clickPoints?.[0] ?? pt);
      const g2 = getEndpointAndTangent(hit.e, pt);
      if (!g1 || !g2) return { nextState: null, logs: ['BLEND: Both objects must be open curves (Line, Arc, open Polyline, or Spline).'] };
      const pts = blendCurves(g1.point, g1.tangent, g2.point, g2.tangent, 24);
      const ent: CadEntity = {
        ...makeBaseProps(doc),
        type: 'spline',
        points: pts.filter((_, i) => i % 4 === 0 || i === pts.length - 1),
        closed: false,
      };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['BLEND: Created tangent-continuous blend spline between curves.'],
      };
    }

    case 'BREAKATPOINT': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc))
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 2) return { nextState: state, logs: ['BREAKATPOINT: No line, arc, or circle at click point.'] };
      if ((doc.constraints ?? []).some((c) => c.kind === 'fix' && c.entityIds.includes(hit.e.id))) {
        return { nextState: null, logs: ['BREAKATPOINT: Parametric FIX constraint prevents breaking anchored object.'] };
      }
      const parts = breakEntityAtPoints(hit.e, pt, pt);
      if (!parts || parts.length === 0) return { nextState: null, logs: ['BREAKATPOINT: Could not split selected object at that point.'] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities.filter((e) => e.id !== hit.e.id), ...parts] }),
        pushUndo: true,
        logs: [`BREAKATPOINT: Split ${hit.e.type.toUpperCase()} into ${parts.length} segment(s).`],
      };
    }

    case 'DIMJOGGED': {
      if (state.step === 0) {
        const hit = doc.entities
          .filter((e) => isEntityVisible(e, doc) && (e.type === 'circle' || e.type === 'arc'))
          .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
          .sort((a, b) => a.d - b.d)[0];
        if (!hit || hit.d > pickTol * 2.5 || (hit.e.type !== 'circle' && hit.e.type !== 'arc')) {
          return { nextState: state, logs: ['DIMJOGGED: Pick a Circle or Arc.'] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.e.id],
            points: [hit.e.center, pt],
            prompt: 'DIMJOGGED: Specify jogged override center location:',
          },
        };
      }
      if (state.step === 1) {
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, pt],
            prompt: 'DIMJOGGED: Specify dimension text location:',
          },
        };
      }
      const [center, rim, jogCenter] = state.points;
      const rawDim = createJoggedRadiusDim(doc, center, rim, jogCenter, pt);
      const dim = bindDimensionAssociations(
        { ...rawDim, ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}) },
        doc,
        1e-2,
        state.entityIds?.[0],
      );
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, dim] }),
        pushUndo: true,
        logs: ['DIMJOGGED: Created associative jogged radius dimension.'],
      };
    }

    case 'DIMBREAK': {
      const hit = doc.entities
        .filter((e) => isEntityVisible(e, doc) && e.type === 'dimension')
        .map((e) => ({ e, d: entityDistanceToPoint(e, pt, doc) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!hit || hit.d > pickTol * 3) return { nextState: state, logs: ['DIMBREAK: Click closer to a dimension line.'] };
      return {
        nextState: null,
        docPatch: (d) => addDimensionBreak(d, hit.e.id, pt),
        pushUndo: true,
        logs: ['DIMBREAK: Added break gap on dimension line.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: `${state.name}: Pick opposite corner of rectangular clip boundary:` },
        };
      }
      const p1 = state.points[0];
      const poly: Point2D[] = [
        { x: Math.min(p1.x, pt.x), y: Math.min(p1.y, pt.y) },
        { x: Math.max(p1.x, pt.x), y: Math.min(p1.y, pt.y) },
        { x: Math.max(p1.x, pt.x), y: Math.max(p1.y, pt.y) },
        { x: Math.min(p1.x, pt.x), y: Math.max(p1.y, pt.y) },
      ];
      const targetId = state.entityIds?.[0];
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => {
            if (e.id !== targetId) return e;
            if (e.type === 'xref') return clipXrefEntity(e, poly);
            if (e.type === 'image') return clipImageEntity(e, poly);
            return e;
          }),
        }),
        pushUndo: true,
        logs: [`${state.name}: Applied rectangular clip boundary.`],
      };
    }

    default: {
      // Direct interactive geometric constraints (GC*)
      const gcSpec = DIRECT_GEOM_CONSTRAINTS[state.name];
      if (gcSpec) {
        const prevIds = state.entityIds ?? [];
        const prevEnts = prevIds
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const slotIdx = prevEnts.length;
        const hit = pickBestEntity(
          doc,
          pt,
          pickTol,
          (e) => !isEntityLocked(e, doc) && isEntityCompatibleForConstraint(gcSpec.kind, e, slotIdx, prevEnts),
        );
        if (!hit) {
          return {
            nextState: state,
            logs: [paramMsg('gcNeedCompatible', { cmd: state.name, label: constraintKindName(gcSpec.kind) })],
          };
        }
        if (gcSpec.arity === 1) {
          const c = buildGeomConstraintForSingle(gcSpec.kind, hit, pt, pickTol * 1.5);
          const res = applyDirectConstraintPatch(doc, [c]);
          if (res.rolledBack) {
            const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { next: state });
            return { nextState: resolve ?? state, logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
          }
          return {
            nextState: { ...state, step: 0, entityIds: [], clickPoints: [] },
            docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
            pushUndo: true,
            logs: [paramMsg('gcAppliedNext', { cmd: state.name, label: constraintKindName(gcSpec.kind) })],
          };
        }
        const ids = [...prevIds, hit.id];
        const clicks = [...(state.clickPoints ?? []), pt];
        if (ids.length === 1) {
          return {
            nextState: {
              ...state,
              step: 1,
              entityIds: ids,
              clickPoints: clicks,
              prompt: paramMsg('gcSecond', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
            },
          };
        }
        if (ids[0] === ids[1] && gcSpec.arity >= 2) {
          return { nextState: state, logs: [paramMsg('gcDistinct', { cmd: state.name })] };
        }
        if (gcSpec.arity === 3 && ids.length === 2) {
          return {
            nextState: {
              ...state,
              step: 2,
              entityIds: ids,
              clickPoints: clicks,
              prompt: paramMsg('gcAxis', { cmd: state.name }),
              options: [{ label: paramMsg('gcMidAxis'), keyword: 'MID' }],
            },
          };
        }
        const e1 = doc.entities.find((e) => e.id === ids[0]);
        const e2 = doc.entities.find((e) => e.id === ids[1]);
        if (!e1 || !e2) return { nextState: null };
        const c = buildGeomConstraintForPair(gcSpec.kind, e1, e2, clicks[0], clicks[1], ids[2]);
        const res = applyDirectConstraintPatch(doc, [c]);
        if (res.rolledBack) {
          const restart: ActiveCommandState = { ...state, step: 0, entityIds: [], clickPoints: [], options: [], prompt: paramMsg('gcFirst', { cmd: state.name, label: constraintKindName(gcSpec.kind) }) };
          const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { next: restart });
          return {
            nextState: resolve ?? restart,
            logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`],
          };
        }
        return {
          nextState: {
            ...state,
            step: 0,
            entityIds: [],
            clickPoints: [],
            options: [],
            prompt: paramMsg('gcNext', { cmd: state.name, label: constraintKindName(gcSpec.kind) }),
          },
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [paramMsg('gcApplied', { cmd: state.name, label: constraintKindName(gcSpec.kind) })],
        };
      }

      // Direct interactive dimensional constraints (DC*)
      const dcSpec = DIRECT_DIM_CONSTRAINTS[state.name];
      if (dcSpec) {
        const prec = doc.settings.precision;
        const prevIds = state.entityIds ?? [];
        const prevEnts = prevIds
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const slotIdx = prevEnts.length;
        const hit = pickBestEntity(
          doc,
          pt,
          pickTol,
          (e) => !isEntityLocked(e, doc) && isEntityCompatibleForConstraint(dcSpec.kind, e, slotIdx, prevEnts),
        );
        if (!hit) {
          return {
            nextState: state,
            logs: [
              dcSpec.allowTwo
                ? `${state.name}: Click a compatible object for ${dcSpec.label}.`
                : `${state.name}: Click a circle or arc.`,
            ],
          };
        }
        if (prevIds.length === 0) {
          const clicks1 = [pt];
          const ptIdx1 = deriveDimPointIndices(dcSpec.kind, [hit], clicks1);
          const measured1 = measureConstraintDefaultValue(dcSpec.kind, [hit], ptIdx1);
          if (!dcSpec.allowTwo) {
            const val = measured1 ?? 10;
            return {
              nextState: {
                ...state,
                step: 2,
                mode: 'VALUE',
                entityIds: [hit.id],
                clickPoints: clicks1,
                numbers: [val],
                prompt: paramMsg('dcValue', { cmd: state.name, label: constraintKindName(dcSpec.kind), val: val.toFixed(prec) }),
                options: [{ label: paramMsg('lockChip', { val: val.toFixed(prec) }), keyword: exactValueText(val) }],
              },
            };
          }
          if (measured1 !== null && Number.isFinite(measured1)) {
            return {
              nextState: {
                ...state,
                step: 1,
                mode: 'PICK_OR_VALUE',
                entityIds: [hit.id],
                clickPoints: clicks1,
                numbers: [measured1],
                prompt: paramMsg('dcValueOrSecond', { cmd: state.name, label: constraintKindName(dcSpec.kind), val: measured1.toFixed(prec) }),
                options: [{ label: paramMsg('lockChip', { val: measured1.toFixed(prec) }), keyword: exactValueText(measured1) }],
              },
            };
          }
          return {
            nextState: {
              ...state,
              step: 1,
              mode: 'PICK',
              entityIds: [hit.id],
              clickPoints: clicks1,
              prompt: paramMsg('dcSecond', { cmd: state.name, label: constraintKindName(dcSpec.kind) }),
            },
          };
        }
        if (prevIds.length === 1 && dcSpec.allowTwo) {
          if (prevIds[0] === hit.id) {
            return { nextState: state, logs: [paramMsg('dcOtherSecond', { cmd: state.name })] };
          }
          const e1 = doc.entities.find((e) => e.id === prevIds[0]);
          if (!e1) return { nextState: null };
          const clicks2 = [...(state.clickPoints ?? []), pt];
          const ptIdx2 = deriveDimPointIndices(dcSpec.kind, [e1, hit], clicks2);
          const measured2 = measureConstraintDefaultValue(dcSpec.kind, [e1, hit], ptIdx2) ?? 10;
          return {
            nextState: {
              ...state,
              step: 2,
              mode: 'VALUE',
              entityIds: [e1.id, hit.id],
              clickPoints: clicks2,
              numbers: [measured2],
              prompt: paramMsg('dcValue', { cmd: state.name, label: constraintKindName(dcSpec.kind), val: measured2.toFixed(prec) }),
              options: [{ label: paramMsg('lockChip', { val: measured2.toFixed(prec) }), keyword: exactValueText(measured2) }],
            },
          };
        }
        return { nextState: state };
      }

      return null;
    }
  }
}

export function tryHandleV3CommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const kw = rawInput.trim().toUpperCase();
  switch (state.name) {
    case 'DELCONSTRAINT': {
      const total = doc.constraints?.length ?? 0;
      const da = paramLang() === 'da';
      if (state.step === 2) {
        const ids = state.entityIds ?? [];
        if (kw === 'YES' || kw === 'JA' || kw === 'Y' || kw === 'J') {
          const removed = deleteConstraintsForEntities(doc, ids);
          const n = total - (removed.constraints?.length ?? 0);
          return {
            nextState: null,
            docPatch: (d) => deleteConstraintsForEntities(d, ids),
            preSolved: true, // removing rules never moves anything
            pushUndo: true,
            logs: [paramMsg('delSome', { n, m: ids.length })],
          };
        }
        if (kw === 'PICK' || kw === 'P' || kw === 'VÆLG') {
          return { nextState: delConstraintPickState(total), selection: new Set<string>() };
        }
        return { nextState: null, logs: [paramMsg('delCancelled')] };
      }
      if (state.step === 1) {
        if (kw === 'YES' || kw === 'JA' || kw === 'Y' || kw === 'J') {
          return {
            nextState: null,
            docPatch: (d) => deleteConstraintsForEntities(d),
            preSolved: true, // removing rules never moves anything
            pushUndo: true,
            logs: [paramMsg('delAllDone', { n: total })],
          };
        }
        return { nextState: null, logs: [paramMsg('delCancelled')] };
      }
      if (kw === 'ALL' || kw === 'ALLE' || kw === 'A') {
        return {
          nextState: {
            ...state,
            step: 1,
            mode: 'CONFIRM',
            prompt: paramMsg('delAllConfirmPrompt', { n: total }),
            options: [
              { label: da ? `Ja, slet alle ${total}` : `Yes, delete all ${total}`, keyword: 'YES' },
              { label: da ? 'Fortryd' : 'Cancel', keyword: 'CANCEL' },
            ],
          },
        };
      }
      const picked = state.entityIds ?? [];
      if ((kw === '' || kw === 'DONE') && picked.length > 0) {
        const removed = deleteConstraintsForEntities(doc, picked);
        const n = total - (removed.constraints?.length ?? 0);
        if (n === 0) return { nextState: null, logs: [paramMsg('delNone')] };
        return {
          nextState: null,
          docPatch: (d) => deleteConstraintsForEntities(d, picked),
          preSolved: true, // removing rules never moves anything
          pushUndo: true,
          selection: new Set<string>(),
          logs: [paramMsg('delSome', { n, m: picked.length })],
        };
      }
      return { nextState: null, logs: [paramMsg('delCancelled')] };
    }
    case 'CONSTRAINT_RESOLVE': {
      let pending: ConflictPending | null = null;
      try {
        pending = state.pendingText ? (JSON.parse(state.pendingText) as ConflictPending) : null;
      } catch {
        pending = null;
      }
      const da = paramLang() === 'da';
      if (pending?.back && (kw === 'VALUE' || kw === 'RET' || kw === 'V')) {
        return { nextState: pending.back };
      }
      const isRemove = kw === 'REMOVE' || kw === 'FJERN' || kw === 'Y' || kw === 'YES' || kw === 'JA';
      const isCancel = kw === '' || kw === 'CANCEL' || kw === 'FORTRYD' || kw === 'N' || kw === 'NO' || kw === 'NEJ';
      // Typing a new value on a dimension conflict retries the value step directly.
      if (pending?.back && !isRemove && !isCancel) {
        return tryHandleV3CommandInput(pending.back, rawInput, doc);
      }
      if (!pending || !isRemove) {
        return { nextState: pending?.next ?? null, logs: [da ? 'Fortrudt — tegningen er uændret.' : 'Cancelled — drawing unchanged.'] };
      }
      const { cmd, removeId } = pending;
      if (pending.stamp !== undefined && pending.stamp !== constraintsStamp(doc)) {
        return {
          nextState: pending.next ?? null,
          logs: [da ? `${cmd}: Bindingerne er ændret siden — intet fjernet.` : `${cmd}: The constraints changed since — nothing removed.`],
        };
      }
      const doneLog = da
        ? `${cmd}: Fjernede den blokerende binding og anvendte den nye.`
        : `${cmd}: Removed the blocking constraint and applied the new one.`;
      if (pending.spec && pending.entityIds) {
        const outcome = tryApplyConstraintSafely(doc, {
          ...pending.spec,
          entityIds: pending.entityIds,
          removeConstraintIds: [removeId],
        });
        if (!outcome.ok) return { nextState: pending.next ?? null, logs: [`${cmd}: ${outcome.warning ?? ''}`] };
        const solvedDoc = outcome.doc;
        return { nextState: pending.next ?? null, docPatch: () => solvedDoc, preSolved: true, pushUndo: true, logs: [doneLog] };
      }
      if (pending.update) {
        const { id, patch } = pending.update;
        const target = (doc.constraints ?? []).find((c) => c.id === id);
        if (!target) return { nextState: pending.next ?? null };
        // `null` in the stored patch means "clear this key" (JSON drops undefined), e.g. an old variable label.
        const patched: ParametricConstraint = { ...target };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === undefined) delete (patched as unknown as Record<string, unknown>)[k];
          else (patched as unknown as Record<string, unknown>)[k] = v;
        }
        const trial: CadDocument = {
          ...doc,
          constraints: (doc.constraints ?? []).filter((c) => c.id !== removeId).map((c) => (c.id === id ? patched : c)),
        };
        // Only the edited rule's sketch is re-solved: an independent sketch elsewhere never moves or blocks the fix.
        const solved = solveConstraintsSafe(trial, {
          scopeEntityIds: new Set(patched.entityIds),
          minimalChange: anchorsForConstraints([patched]),
        });
        if (solved.rolledBack || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
          return { nextState: pending.next ?? null, logs: [`${cmd}: ${solved.warning ?? paramMsg('unstable')}`] };
        }
        const solvedDoc = solved.doc;
        return { nextState: pending.next ?? null, docPatch: () => solvedDoc, preSolved: true, pushUndo: true, logs: [doneLog] };
      }
      const constraints = pending.constraints ?? [];
      const withoutBlocking = (d: CadDocument): CadDocument => ({
        ...d,
        constraints: (d.constraints ?? []).filter((c) => c.id !== removeId),
      });
      const res = applyDirectConstraintPatch(withoutBlocking(doc), constraints);
      if (res.rolledBack) {
        return { nextState: pending.next ?? null, logs: [`${cmd}: ${res.warning ?? ''}`] };
      }
      const solvedDirect = res.doc;
      return { nextState: pending.next ?? null, docPatch: () => solvedDirect, preSolved: true, pushUndo: true, logs: [doneLog] };
    }
    case 'GRADIENT':
      if (kw === 'LINEAR' || kw === 'RADIAL' || kw === 'CYLINDRICAL') {
        return {
          nextState: { ...state, mode: kw.toLowerCase(), prompt: `GRADIENT (${kw}): Click inside closed area:` },
          logs: [`Gradient style set to ${kw}.`],
        };
      }
      return null;

    case 'HELIX': {
      const val = Number(rawInput.trim());
      if (Number.isFinite(val) && val > 0) {
        if (state.step === 1 && state.points.length >= 1) {
          return {
            nextState: {
              ...state,
              step: 2,
              numbers: [val],
              prompt: `HELIX (R1=${val.toFixed(1)}): Specify outer (top) radius or point:`,
            },
          };
        }
        if (state.step === 2 && state.points.length >= 1) {
          const r1 = state.numbers?.[0] ?? 10;
          const r2 = val;
          const spiralPts = generateHelix2D(state.points[0], r1, r2, 3, true, 32);
          const ent: CadEntity = {
            ...makeBaseProps(doc),
            type: 'polyline',
            vertices: spiralPts.map((p) => ({ x: p.x, y: p.y })),
            closed: false,
          };
          return {
            nextState: null,
            docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
            pushUndo: true,
            logs: [`HELIX: Created 3-turn 2D spiral (R1=${r1.toFixed(1)}, R2=${r2.toFixed(1)}).`],
          };
        }
      }
      return null;
    }

    case 'CETRANSPARENCY': {
      const raw = rawInput.trim();
      if (raw === '') {
        const currentPct = Math.round((doc.settings.defaultTransparency ?? 0) * 100);
        return {
          nextState: null,
          logs: [`CETRANSPARENCY: Kept default object transparency at ${currentPct}%.`],
        };
      }
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > 90) {
        return { nextState: state, logs: ['Enter a number between 0 and 90.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, defaultTransparency: val / 100 } }),
        logs: [`CETRANSPARENCY: Default object transparency set to ${val}%.`],
      };
    }

    case 'SPLINEDIT': {
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      if (kw === 'CV' || kw === 'FIT') {
        const mode = kw === 'CV' ? 'cv' : 'fit';
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => (e.id === id && e.type === 'spline' ? { ...e, mode } : e)),
          }),
          pushUndo: true,
          logs: [`SPLINEDIT: Switched spline to ${kw} mode.`],
        };
      }
      if (kw === 'CLOSE' || kw === 'C' || kw === 'OPEN') {
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) =>
              e.id === id && e.type === 'spline'
                ? { ...e, closed: !e.closed, knots: undefined }
                : e,
            ),
          }),
          pushUndo: true,
          logs: ['SPLINEDIT: Toggled spline Close/Open.'],
        };
      }
      if (kw === 'REVERSE' || kw === 'R') {
        const isFixed = (doc.constraints ?? []).some((c) => c.kind === 'fix' && c.entityIds.includes(id));
        if (isFixed) {
          return {
            nextState: null,
            logs: ['SPLINEDIT: Parametric FIX constraint prevents reversing anchored spline.'],
          };
        }
        return {
          nextState: null,
          docPatch: (d) => {
            const target = d.entities.find((e) => e.id === id && e.type === 'spline');
            if (!target || target.type !== 'spline') return d;
            const reversedDoc: CadDocument = {
              ...d,
              entities: d.entities.map((e) => {
                if (e.id !== id || e.type !== 'spline') return e;
                const revPoints = reversePoints(e.points);
                const revWeights = e.weights ? reversePoints(e.weights) : undefined;
                let revKnots: number[] | undefined;
                if (e.knots && e.knots.length >= 2) {
                  const kSum = e.knots[0] + e.knots[e.knots.length - 1];
                  revKnots = reversePoints(e.knots).map((k) => kSum - k);
                }
                return {
                  ...e,
                  points: revPoints,
                  ...(revWeights ? { weights: revWeights } : {}),
                  ...(revKnots ? { knots: revKnots } : {}),
                };
              }),
            };
            return remapConstraintsAfterReverse(reversedDoc, [target]);
          },
          pushUndo: true,
          logs: ['SPLINEDIT: Reversed spline control points.'],
        };
      }
      return { nextState: null };
    }

    case 'TCASE': {
      const modeMap: Record<string, 'upper' | 'lower' | 'title' | 'sentence' | 'toggle'> = {
        UPPER: 'upper',
        U: 'upper',
        LOWER: 'lower',
        L: 'lower',
        TITLE: 'title',
        T: 'title',
        SENTENCE: 'sentence',
        S: 'sentence',
        TOGGLE: 'toggle',
      };
      const mode = modeMap[kw];
      if (!mode) return { nextState: state, logs: ['Choose UPPER, LOWER, TITLE, SENTENCE, or TOGGLE.'] };
      const idSet = new Set(state.entityIds ?? []);
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (idSet.has(e.id) ? changeTextCase([e], mode)[0] : e)),
        }),
        pushUndo: true,
        logs: [`TCASE: Converted text case to ${mode.toUpperCase()}.`],
      };
    }

    case 'ARCTEXT': {
      const text = rawInput.trim();
      const arc = doc.entities.find((e) => e.id === state.entityIds?.[0] && e.type === 'arc');
      if (!text || !arc || arc.type !== 'arc') return { nextState: null };
      const ent: ArcTextEntity = createArcTextEntity({
        ...makeBaseProps(doc),
        layer: doc.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : doc.currentLayer,
        center: { ...arc.center },
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        text,
        height: doc.settings.textHeight || 10,
        side: 'convex',
        offsetFromArc: 4,
      });
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        selection: new Set([ent.id]),
        logs: [`ARCTEXT: Placed "${text}" along arc.`],
      };
    }

    case 'GOTOURL': {
      const url = rawInput.trim();
      const id = state.entityIds?.[0];
      if (!id) return { nextState: null };
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (e.id === id ? { ...e, url: url || undefined } : e)),
        }),
        pushUndo: true,
        logs: [url ? `GOTOURL: Attached hyperlink "${url}".` : 'GOTOURL: Removed hyperlink.'],
      };
    }

    case 'XCLIP':
    case 'IMAGECLIP':
      if (kw === 'OFF') {
        const targetId = state.entityIds?.[0];
        return {
          nextState: null,
          docPatch: (d) => ({
            ...d,
            entities: d.entities.map((e) => {
              if (e.id !== targetId) return e;
              if (e.type === 'xref') return clipXrefEntity(e, undefined);
              if (e.type === 'image') return clipImageEntity(e, undefined);
              return e;
            }),
          }),
          pushUndo: true,
          logs: [`${state.name}: Removed clip boundary.`],
        };
      }
      return null;

    case 'SKETCH':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null };
        const ent: CadEntity = {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: state.points.map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: [`SKETCH: Created freehand sketch (${state.points.length} vertices).`],
        };
      }
      return null;

    case 'SPLINECV':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE' || kw === 'C') {
        if (state.points.length < 2) return { nextState: null };
        const ent: CadEntity = {
          ...makeBaseProps(doc),
          type: 'spline',
          points: state.points,
          closed: kw === 'C',
          mode: 'cv',
          degree: 3,
        };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: [`SPLINECV: Created NURBS CV spline (${state.points.length} control vertices).`],
        };
      }
      return null;

    case 'SUPERHATCH': {
      const boundaryId = state.entityIds?.[0];
      const boundary = doc.entities.find((e) => e.id === boundaryId);
      const loops = boundary ? entityToClosedLoops(boundary) : null;
      if (!loops) return { nextState: null, logs: ['SUPERHATCH: Boundary no longer valid.'] };

      if (state.step === 0) {
        const requested = rawInput.trim() || state.mode || Object.keys(doc.blocks)[0];
        const matchedName = Object.keys(doc.blocks).find((k) => k.toUpperCase() === requested.toUpperCase());
        if (!matchedName) {
          return { nextState: state, logs: [`SUPERHATCH: Block "${requested}" not found. Available: ${Object.keys(doc.blocks).join(', ')}`] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            mode: matchedName,
            prompt: `SUPERHATCH (${matchedName}): Enter grid spacing in drawing units (default 60):`,
            options: [
              { label: '40', keyword: '40' },
              { label: '60', keyword: '60' },
              { label: '100', keyword: '100' },
            ],
          },
        };
      }

      const spacing = rawInput.trim() === '' ? 60 : Number(rawInput.trim());
      if (!Number.isFinite(spacing) || spacing <= 0) {
        return { nextState: state, logs: ['SUPERHATCH: Enter a positive numeric spacing.'] };
      }
      const blkName = state.mode || Object.keys(doc.blocks)[0];
      const inserts = createSuperHatchPattern(doc, loops[0], blkName, spacing).map((ins) => ({
        ...ins,
        clipPolygon: loops[0].map((p) => ({ x: p.x, y: p.y })),
      }));
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...inserts] }),
        pushUndo: true,
        logs: [`SUPERHATCH: Tiled block "${blkName}" (${inserts.length} clipped instances, spacing=${spacing}).`],
      };
    }

    case 'LASSO':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === 'WINDOW' || kw === 'W') {
        return {
          nextState: {
            ...state,
            mode: 'window',
            prompt: `LASSO (Window · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === 'CROSSING' || kw === 'C') {
        return {
          nextState: {
            ...state,
            mode: 'crossing',
            prompt: `LASSO (Crossing · ${state.points.length} pts): Click vertices or Enter to apply:`,
          },
        };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 3) return { nextState: null, logs: ['LASSO: Need at least 3 points.'] };
        const isCrossing = state.mode !== 'window';
        const sel = selectEntitiesByLasso(doc, state.points, isCrossing);
        return { nextState: null, selection: sel, logs: [`LASSO (${isCrossing ? 'Crossing' : 'Window'}): Selected ${sel.size} object(s).`] };
      }
      return null;

    case 'FENCE':
      if (kw === 'U' && state.points.length > 0) {
        const pts = state.points.slice(0, -1);
        return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
      }
      if (kw === '' || kw === 'DONE') {
        if (state.points.length < 2) return { nextState: null, logs: ['FENCE: Need at least 2 points.'] };
        const sel = selectEntitiesByFence(doc, state.points);
        return { nextState: null, selection: sel, logs: [`FENCE: Selected ${sel.size} object(s) crossed by fence.`] };
      }
      return null;

    default: {
      const gcSpec = DIRECT_GEOM_CONSTRAINTS[state.name];
      if (gcSpec) {
        if (gcSpec.arity === 3 && (state.entityIds?.length ?? 0) === 2 && (kw === '' || kw === 'MID')) {
          const e1 = doc.entities.find((e) => e.id === state.entityIds![0]);
          const e2 = doc.entities.find((e) => e.id === state.entityIds![1]);
          if (!e1 || !e2) return { nextState: null };
          const c = buildGeomConstraintForPair('symmetric', e1, e2);
          const res = applyDirectConstraintPatch(doc, [c]);
          if (res.rolledBack) {
            const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds);
            return { nextState: resolve, logs: [`${state.name}: ${res.warning ?? paramMsg('gcConflictSkipped')}`] };
          }
          return {
            nextState: null,
            docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
            pushUndo: true,
            logs: [paramMsg('gcSymMid', { cmd: state.name })],
          };
        }
        if (kw === '') {
          return { nextState: null, logs: [paramMsg('cmdFinished', { cmd: state.name })] };
        }
        return null;
      }

      const dcSpec = DIRECT_DIM_CONSTRAINTS[state.name];
      if (dcSpec) {
        const ids = state.entityIds ?? [];
        if (ids.length === 0) {
          return kw === '' ? { nextState: null, logs: [paramMsg('cmdCancelled', { cmd: state.name })] } : null;
        }
        // While still waiting for a second object pick (e.g. DCANGLE or circle/point DCDISTANCE), do not accept a value yet
        if (state.mode === 'PICK') {
          if (kw === '') return { nextState: null, logs: [paramMsg('cmdCancelled', { cmd: state.name })] };
          return { nextState: state, logs: [paramMsg('dcSecondFirst', { cmd: state.name })] };
        }
        const defaultVal = state.numbers?.[0];
        const raw = rawInput.trim();
        const expr = raw === '' ? (defaultVal !== undefined ? exactValueText(defaultVal) : '') : raw;
        if (!expr) return { nextState: null };
        const num = Number(expr);
        const isPlainNum = Number.isFinite(num);
        // Check the value before solving: an unknown variable / broken formula or a size <= 0 gets a precise message
        // (and the prompt stays open for a new value) instead of a generic solver failure.
        const paramValues = resolveParameters(doc.parameters ?? []).values;
        const evaluated = isPlainNum ? num : evalParamExpr(expr, paramValues);
        if (evaluated === null || !Number.isFinite(evaluated)) {
          const names = Object.keys(paramValues);
          const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }) : '';
          return { nextState: state, logs: [`${state.name}: ${paramMsg('badFormula', { expr, known })}`] };
        }
        if (dimensionValueMustBePositive(dcSpec.kind) && evaluated <= 0) {
          return { nextState: state, logs: [paramMsg('dcPositive', { cmd: state.name })] };
        }
        const pickedEnts = ids
          .map((id) => doc.entities.find((e) => e.id === id))
          .filter((e): e is CadEntity => Boolean(e));
        const pointIndices = deriveDimPointIndices(dcSpec.kind, pickedEnts, state.clickPoints);
        const c: ParametricConstraint = {
          id: createId('con'),
          category: 'dimensional',
          kind: dcSpec.kind,
          entityIds: ids,
          expression: expr,
          ...(isPlainNum ? { targetValue: num } : {}),
          ...(pointIndices ? { pointIndices } : {}),
        };
        const res = applyDirectConstraintPatch(doc, [c]);
        if (res.rolledBack) {
          const resolve = conflictResolveState(state.name, doc, { constraints: [c] }, res.removableIds, { back: state });
          return {
            nextState: resolve ?? state,
            logs: [`${state.name}: ${res.warning ?? paramMsg('dcBadOrConflict')}`],
          };
        }
        return {
          nextState: null,
          docPatch: (d) => applyDirectConstraintPatch(d, [c]).doc,
          pushUndo: true,
          logs: [paramMsg('dcApplied', { cmd: state.name, label: constraintKindName(dcSpec.kind), v: expr })],
        };
      }

      return null;
    }
  }
}

export function tryComputeV3Preview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
): CommandPreview | null {
  if (state.name === 'SKETCH' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: [...state.points, cursor].map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        },
      ],
      rubberBands: [],
    };
  }
  if (state.name === 'SPLINECV' && state.points.length >= 1) {
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'spline',
          points: [...state.points, cursor],
          closed: false,
          mode: 'cv',
          degree: 3,
        },
      ],
      rubberBands: [{ p1: state.points[state.points.length - 1], p2: cursor, dashed: true }],
    };
  }
  if (state.name === 'HELIX' && state.step === 2 && state.points.length >= 1) {
    const r1 = state.numbers?.[0] ?? 10;
    const r2 = Math.max(1, dist(state.points[0], cursor));
    const pts = generateHelix2D(state.points[0], r1, r2, 3, true, 24);
    return {
      entities: [{ ...makeBaseProps(doc), type: 'polyline', vertices: pts.map((p) => ({ x: p.x, y: p.y })), closed: false }],
      rubberBands: [{ p1: state.points[0], p2: cursor, dashed: true }],
    };
  }
  if ((state.name === 'XCLIP' || state.name === 'IMAGECLIP') && state.step === 1 && state.points.length === 1) {
    const p1 = state.points[0];
    return {
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'polyline',
          vertices: [p1, { x: cursor.x, y: p1.y }, cursor, { x: p1.x, y: cursor.y }],
          closed: true,
        },
      ],
      rubberBands: [],
    };
  }
  if ((state.name === 'LASSO' || state.name === 'FENCE') && state.points.length >= 1) {
    const pts = [...state.points, cursor];
    const bands = [];
    for (let i = 0; i < pts.length - 1; i++) {
      bands.push({ p1: pts[i], p2: pts[i + 1], color: state.name === 'FENCE' ? '#f59e0b' : '#4ade80', dashed: true });
    }
    return { entities: [], rubberBands: bands };
  }
  if (
    (DIRECT_GEOM_CONSTRAINT_NAMES.has(state.name) || DIRECT_DIM_CONSTRAINT_NAMES.has(state.name)) &&
    (state.entityIds?.length ?? 0) >= 1 &&
    state.mode !== 'VALUE'
  ) {
    const picked = (state.entityIds ?? [])
      .map((id) => doc.entities.find((e) => e.id === id))
      .filter((e): e is CadEntity => Boolean(e));
    const lastClick = state.clickPoints?.[state.clickPoints.length - 1];
    return {
      entities: picked,
      rubberBands: lastClick ? [{ p1: lastClick, p2: cursor, color: '#22d3ee', dashed: true }] : [],
    };
  }
  return null;
}
