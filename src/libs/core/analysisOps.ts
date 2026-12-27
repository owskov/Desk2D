import { generateRevCloudVertices, intersectPrimitives, type Point2D } from '@geom/index';
import { createDefaultLayers, type BlockDefinition, type CadDocument, type CadEntity, type EntityType, type InsertEntity, type Layer, type TableEntity } from './types';
import { computeDimensionGeometry, createId, detectEnclosedLoops, entityBBox, exactLoopsNetArea, entityToPrimitives, getEntityMetrics, insertAttributeSlots, translateEntity } from './entityOps';
import { resolveDynamicInsertEntities } from './blockOps';
import { changeCloudsFromBoxes, changedPairCloudParts, isRevisionCloudLayer, objectCloudParts, type ChangeBox } from './compareClouds';
import { getLayerMap, isEntityVisible } from './colors';
import { countBlocksWithNested } from './blockTally';
import { findTableName } from './tableNames';

export interface DwgCompareMovedPair { from: CadEntity; to: CadEntity; dx: number; dy: number }
/** What changed on an object that is surely the same object in both drawings. */
export type DwgCompareChangeKind = 'radius' | 'length' | 'text' | 'layer' | 'dimension';
/**
 * One object changed in place (opt-in via `detectChanges`): `from` lives in A, `to` in B, and `valueA` / `valueB`
 * are the radius, line length, text or layer name in each drawing, or a dimension's value as it is shown (its label).
 */
export interface DwgCompareChangedPair { from: CadEntity; to: CadEntity; kind: DwgCompareChangeKind; valueA: number | string; valueB: number | string }
export interface DwgCompareResult {
  onlyInA: CadEntity[];
  onlyInB: CadEntity[];
  unchanged: CadEntity[];
  revClouds: Point2D[][];
  summary: string;
  /** Objects that only changed position (opt-in via `detectMoves`): `from` lives in A, `to` in B. */
  moved?: DwgCompareMovedPair[];
  /** Objects changed in place — radius, length, text or layer (opt-in via `detectChanges`). */
  changed?: DwgCompareChangedPair[];
  /** Position and DXF handle matches can imply different additions or removals. */
  needsDxfIdentityChoice?: boolean;
  /** One otherwise unmatched pair has identical geometry but only one member has a DXF handle. */
  possibleDxfSaveMove?: { from: Point2D; to: Point2D };
  /** Position-based suggestions when several unmatched objects could have gained DXF handles. */
  possibleDxfSaveMoves?: { from: Point2D; to: Point2D }[];
  /** The move search exceeded its work limit, so an unmatched object is not safely classified yet. */
  moveMatchingIncomplete?: boolean;
  /** Objects skipped because their layer is off/frozen or the object is hidden (opt-in via `skipHiddenLayers`). */
  skippedHidden?: number;
  /**
   * Block definitions and layers of drawing B, so B-only objects (`onlyInB`, `moved[].to`) are drawn with B's own
   * block geometry — a block that is new or edited in B must not be drawn with A's definition.
   */
  comparedBlocks?: Record<string, BlockDefinition>;
  comparedLayers?: Layer[];
  /** With "ignore hidden layers": B's blocks with the ignored parts hidden — what the overlay draws (set only then). */
  shownBlocks?: Record<string, BlockDefinition>;
  /** With "ignore hidden layers": the ignored layer names (lower case), so the overlay can hide them in this drawing's blocks too. */
  ignoredLayers?: string[];
  /** World box of every changed object by id ("A:id" / "B:id"): the zoom to a change and its mark on the canvas. */
  changeBoxes?: Record<string, ChangeBox>;
  /**
   * What the clouds wrap, by the same keys, so a filtered view can rebuild its clouds: a text with clear space round
   * it, a dimension with its value, a line that changed length only where it changed (a pair's parts sit under its
   * "B:" key). A key without parts falls back to its change box.
   */
  cloudParts?: Record<string, ChangeBox[]>;
  /** Display direction chosen by the user: drawing A is the NEWER revision (A-only = added, green). */
  currentIsNewer?: boolean;
  /** Display only: the change picked in the result list ("A:id" / "B:id"), marked on the canvas. */
  focusKey?: string;
}
export { changeCloudsFromBoxes, type ChangeBox } from './compareClouds';
export interface DwgCompareOptions {
  /** Ignore objects on layers that are off or frozen (and hidden objects) in either drawing. */
  skipHiddenLayers?: boolean;
  /** Report objects that only moved as one "moved" pair instead of one removed + one added. */
  detectMoves?: boolean;
  /** Explicit choice for independent revisions when DXF handles disagree with in-place geometry. */
  dxfIdentity?: 'positions' | 'handles';
  /** Explicitly accept the position-based matches for objects that may have gained DXF handles. */
  matchDxfSaveMove?: boolean;
  /**
   * Report an object that is surely the same object with one changed property (radius, line length, text or
   * layer) as one "changed" pair instead of one removed + one added. See `findChangedPairs` for the rule.
   */
  detectChanges?: boolean;
}
/** Keys that differ between revisions without being a drawing change (internal ids, DXF handles, import diagnostics). */
const COMPARE_IGNORED_KEYS = new Set(['id', 'dxfHandle', 'importedZ']);
function compareSignatureValues(a: unknown, b: unknown, numberMatches: (difference: number) => boolean): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isFinite(a) && Number.isFinite(b) && numberMatches(Math.abs(a - b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => compareSignatureValues(v, b[i], numberMatches));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(aa), ...Object.keys(bb)]);
    for (const k of COMPARE_IGNORED_KEYS) keys.delete(k);
    return [...keys].every((k) => compareSignatureValues(aa[k], bb[k], numberMatches));
  }
  return a === b;
}

function equal(a: unknown, b: unknown, tol: number): boolean {
  return compareSignatureValues(a, b, (difference) => difference <= tol);
}

function requiredNumericTolerance(a: Float64Array, b: Float64Array, limit: number): number {
  let required = 0;
  for (let index = 0; index < a.length; index++) {
    const difference = Math.abs(a[index] - b[index]);
    if (difference > limit) return Infinity;
    if (difference > required) required = difference;
  }
  return required;
}

/**
 * Block definitions with their parts on the given (lower-case) layers hidden. Parts on layer "0" inherit the
 * layer of the insert around them, so they stay (the resolved part carries that layer and is checked then).
 * Hidden, not removed, so visibility-state indices of dynamic blocks still point at the same parts.
 */
export function hideBlockPartsOnLayers(d: CadDocument, layers: ReadonlySet<string>): CadDocument {
  if (layers.size === 0) return d;
  const off = (c: CadEntity) => c.layer !== '0' && layers.has(String(c.layer).toLowerCase());
  let changed = false;
  const blocks: Record<string, BlockDefinition> = {};
  for (const [name, def] of Object.entries(d.blocks)) {
    if (def.entities.some(off)) { changed = true; blocks[name] = { ...def, entities: def.entities.map((c) => (off(c) ? { ...c, visible: false } : c)) }; }
    else blocks[name] = def;
  }
  return changed ? { ...d, blocks } : d;
}
function compareSignature(ent: CadEntity, doc: CadDocument, offLayers?: ReadonlySet<string>): unknown {
  const layerMap = getLayerMap(doc);
  const colorOf = (e: CadEntity) => (e.color === 'BYLAYER' ? (layerMap.get(e.layer.toLowerCase())?.color ?? '#e6edf3') : e.color);
  const layer = ent.layer.toLowerCase();
  if (ent.type === 'insert') {
    // A block is compared by what it shows: its children with their effective (layer) colour, minus
    // children on layers that are off when "ignore hidden layers" is on.
    const children = resolveDynamicInsertEntities(ent, doc, { applyLayerVisibility: false })
      .filter((c) => !offLayers || (c.visible !== false && !offLayers.has(String(c.layer).toLowerCase())))
      .map((c) => ({ ...c, layer: c.layer.toLowerCase(), visible: c.visible !== false, __resolvedColor: colorOf(c) }));
    // Attribute values are block DATA (item numbers in the parts list) even when the attribute is invisible
    // and draws nothing: compare the effective value of every attribute (an explicit value, also blank, wins).
    const slots = insertAttributeSlots(ent, Object.prototype.hasOwnProperty.call(doc.blocks, ent.blockName) ? doc.blocks[ent.blockName] : undefined);
    const attValues = slots.filter((s) => !s.extra).map((s) => [s.key.toUpperCase(), s.value]);
    const extraAttValues = slots
      .filter((s) => s.extra)
      .map((s) => [s.key.toUpperCase(), s.value])
      .sort(([tagA, valueA], [tagB, valueB]) => tagA.localeCompare(tagB) || valueA.localeCompare(valueB));
    // DXFOUT writes effective ATTRIB geometry even if the insert had no overrides.
    // The resolved text already includes that geometry and any actual visual overrides.
    return {
      ...ent, layer, visible: ent.visible !== false, attributes: undefined, attributeOverrides: undefined, attributeTags: undefined, exactAttributes: undefined,
      __resolvedColor: colorOf(ent), __resolvedChildren: children, __attValues: attValues, __extraAttValues: extraAttValues,
    };
  }
  return { ...ent, layer, visible: ent.visible !== false, __resolvedColor: colorOf(ent) };
}
function bboxCenter(e: CadEntity, doc: CadDocument): Point2D | null {
  const b = entityBBox(e, doc);
  if (![b.minX, b.maxX, b.minY, b.maxY].every(Number.isFinite)) return null;
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}
const movePoint = (e: CadEntity, doc: CadDocument) => e.type === 'insert' ? e.position : bboxCenter(e, doc);

function movedPair(
  a: CadEntity, b: CadEntity, dx: number, dy: number, docA: CadDocument,
  pointB: Point2D, signatureB: unknown, tol: number, offLayers?: ReadonlySet<string>,
): DwgCompareMovedPair | undefined {
  if (b.type !== a.type || b.layer.toLowerCase() !== a.layer.toLowerCase() || Math.hypot(dx, dy) <= tol) return undefined;
  if (a.type === 'insert' && b.type === 'insert' && a.blockName !== b.blockName) return undefined;
  // translateEntity also moves imported ATTRIB placement, so a moved block with attributes still matches (#176).
  const shifted = translateEntity(a, dx, dy);
  // Allow rounding from subtracting world coordinates without letting a large origin mask a shape change.
  const scale = Math.max(Math.abs(pointB.x), Math.abs(pointB.y), Math.abs(dx), Math.abs(dy));
  if (equal(compareSignature(shifted, docA, offLayers), signatureB, Math.max(tol, scale * Number.EPSILON * 8))) {
    return { from: a, to: b, dx, dy };
  }
}

const drawingHandle = (entity: CadEntity) => entity.dxfHandle?.trim().toUpperCase();

function uniqueAddresses(
  entities: readonly CadEntity[], address: (entity: CadEntity) => string | undefined,
): Map<string, number | null> {
  const indices = new Map<string, number | null>();
  entities.forEach((entity, index) => {
    const key = address(entity);
    if (key) indices.set(key, indices.has(key) ? null : index);
  });
  return indices;
}

type IndexedMove = { a: number; b: number; pair: DwgCompareMovedPair };

function moveFamily(entity: CadEntity): string {
  return `${entity.type}\0${entity.layer.toLowerCase()}\0${entity.type === 'insert' ? entity.blockName : ''}`;
}

function displacedHandleMoves(
  candidates: IndexedMove[], unchanged: ReadonlyMap<number, number>,
  entsA: CadEntity[], entsB: CadEntity[],
  docA: CadDocument, docB: CadDocument, uniqueA: ReadonlyMap<string, number | null>, uniqueB: ReadonlyMap<string, number | null>,
  tol: number,
) {
  const confirmed: IndexedMove[] = [];
  const disputed: IndexedMove[] = [];
  const protectedPositions = new Set<CadEntity>();
  if (candidates.length === 0) return { confirmed, disputed, protectedPositions };
  const unchangedInB = new Map(Array.from(unchanged, ([a, b]) => [b, a]));
  const byA = new Map(candidates.map((move) => [move.a, move]));
  const occupiedA = new Set([...(docA.dxfAuxiliaryHandles ?? []), ...(docA.dxfAttributeHandles ?? [])]);
  const occupiedB = new Set([...(docB.dxfAuxiliaryHandles ?? []), ...(docB.dxfAttributeHandles ?? [])]);
  const replacementHandle = (
    entity: CadEntity, own: ReadonlyMap<string, number | null>, other: ReadonlyMap<string, number | null>,
    destination: CadDocument, origin: CadDocument, auxiliaryHandles: ReadonlySet<string>,
  ) => {
    const handle = drawingHandle(entity);
    if (!handle) return true;
    if (own.get(handle) == null || auxiliaryHandles.has(handle)) return false;
    if (!other.has(handle)) return true;
    const index = other.get(handle);
    if (index == null) return false;
    const occupant = origin.entities[index];
    const family = moveFamily(occupant);
    if (moveFamily(entity) === family) return false;
    const originalPosition = movePoint(occupant, origin);
    // The same anchor can still exist if the layer is filtered or the object was
    // edited. A deleted guide cannot supply evidence of a reused handle.
    return !!originalPosition && destination.entities.some((candidate) => {
      if (moveFamily(candidate) !== family) return false;
      const position = movePoint(candidate, destination);
      return position && Math.hypot(position.x - originalPosition.x, position.y - originalPosition.y) <= tol;
    });
  };
  for (const first of candidates) {
    const atOldPosition = unchanged.get(first.a);
    const replaced = atOldPosition !== undefined
      && replacementHandle(entsB[atOldPosition], uniqueB, uniqueA, docB, docA, occupiedA);
    if (atOldPosition !== undefined && !replaced) continue;
    const chain = [first];
    let tail: IndexedMove | undefined = first;
    let replacedAtDestination = false;
    while (tail) {
      const previousPosition = unchangedInB.get(tail.b);
      if (previousPosition === undefined) break;
      replacedAtDestination = replacementHandle(entsA[previousPosition], uniqueA, uniqueB, docA, docB, occupiedB);
      if (replacedAtDestination) break;
      tail = byA.get(previousPosition);
      if (tail) chain.push(tail);
    }
    if (!tail) continue;
    if (replaced && replacedAtDestination) continue;
    if (replaced || replacedAtDestination || chain.length > 1) {
      // Protect the unsettled ends before proximity matching. Otherwise an unrelated
      // addition close to an endpoint can disappear as a guessed move.
      if (atOldPosition === undefined) protectedPositions.add(first.pair.from);
      if (!unchangedInB.has(tail.b)) protectedPositions.add(tail.pair.to);
      disputed.push(...chain);
      continue;
    }
    for (const move of chain) confirmed.push(move);
  }
  return { confirmed, disputed, protectedPositions };
}

type GeometricMoveCandidate = { pair: DwgCompareMovedPair; from: Point2D; to: Point2D; distance: number };
type GeometricMoveSearch = { matches: GeometricMoveCandidate[]; incomplete: boolean };
const MAX_GEOMETRIC_MOVE_WORK = 500_000;

// Shortest augmenting paths for the rectangular assignment. Real costs are in [0, 1].
// An unmatched row costs more than any total of real edges, so cardinality comes first.
function minimumCostAssignment(
  rowCount: number, columnCount: number, costAt: (row: number, column: number) => number,
): [number, number][] {
  const columns = columnCount + rowCount;
  const rowPotential = new Float64Array(rowCount + 1);
  const columnPotential = new Float64Array(columns + 1);
  const owner = new Int32Array(columns + 1);
  const previous = new Int32Array(columns + 1);
  const slack = new Float64Array(columns + 1);
  const visited = new Uint8Array(columns + 1);
  for (let row = 1; row <= rowCount; row++) {
    owner[0] = row;
    slack.fill(Infinity);
    visited.fill(0);
    let column = 0;
    do {
      visited[column] = 1;
      const activeRow = owner[column];
      let delta = Infinity;
      let next = 0;
      for (let index = 1; index <= columns; index++) {
        if (visited[index]) continue;
        const cost = index <= columnCount ? costAt(activeRow - 1, index - 1) : rowCount + 1;
        const reduced = cost - rowPotential[activeRow] - columnPotential[index];
        if (reduced < slack[index]) {
          slack[index] = reduced;
          previous[index] = column;
        }
        if (slack[index] < delta) {
          delta = slack[index];
          next = index;
        }
      }
      for (let index = 0; index <= columns; index++) {
        if (visited[index]) {
          rowPotential[owner[index]] += delta;
          columnPotential[index] -= delta;
        } else {
          slack[index] -= delta;
        }
      }
      column = next;
    } while (owner[column] !== 0);

    do {
      const prior = previous[column];
      owner[column] = owner[prior];
      column = prior;
    } while (column !== 0);
  }
  const assignment: [number, number][] = [];
  for (let column = 1; column <= columnCount; column++) {
    if (owner[column]) assignment.push([owner[column] - 1, column - 1]);
  }
  return assignment;
}

const orderPoints = (a: Point2D, b: Point2D) => a.x - b.x || a.y - b.y;

function assignGeometricMoves(candidates: GeometricMoveCandidate[], reverseOnTie: boolean): GeometricMoveCandidate[] {
  if (candidates.length <= 1) return candidates;

  const left = new Map<CadEntity, Point2D>(), right = new Map<CadEntity, Point2D>();
  let maxDistance = 0;
  for (const { pair, from, to, distance } of candidates) {
    left.set(pair.from, from);
    right.set(pair.to, to);
    maxDistance = Math.max(maxDistance, distance);
  }
  const orderEndpoints = (positions: ReadonlyMap<CadEntity, Point2D>) =>
    [...positions].sort(([a, p], [b, q]) => orderPoints(p, q) || a.id.localeCompare(b.id));
  const orderedLeft = orderEndpoints(left), orderedRight = orderEndpoints(right);
  let reverse = left.size > right.size;
  if (left.size === right.size) {
    // Canonical axes give the same assignment when the active drawing is switched.
    const firstDifferent = orderedLeft.findIndex(([, point], i) => orderPoints(point, orderedRight[i][1]) !== 0);
    reverse = firstDifferent < 0
      ? reverseOnTie
      : orderPoints(orderedLeft[firstDifferent][1], orderedRight[firstDifferent][1]) > 0;
  }
  const rows = new Map((reverse ? orderedRight : orderedLeft).map(([entity], index) => [entity, index]));
  const columns = new Map((reverse ? orderedLeft : orderedRight).map(([entity], index) => [entity, index]));
  const matrix = Array.from({ length: rows.size }, () => new Array<GeometricMoveCandidate | undefined>(columns.size));
  for (const candidate of candidates) {
    const { from, to } = candidate.pair;
    matrix[rows.get(reverse ? to : from)!][columns.get(reverse ? from : to)!] = candidate;
  }
  // Squared distance favors coherent moves when several assignments cover the same objects.
  // Normalizing keeps the cardinality penalty usable at any drawing scale.
  const chosen = minimumCostAssignment(rows.size, columns.size, (row, column) => {
    const candidate = matrix[row][column];
    return candidate ? (candidate.distance / maxDistance) ** 2 : Infinity;
  });
  return chosen.map(([row, column]) => matrix[row][column]!);
}

function assignIndependentMoves(candidates: GeometricMoveCandidate[], reverseOnTie: boolean): GeometricMoveSearch {
  const bySource = new Map<CadEntity, GeometricMoveCandidate[]>();
  const byTarget = new Map<CadEntity, GeometricMoveCandidate[]>();
  const add = (index: Map<CadEntity, GeometricMoveCandidate[]>, entity: CadEntity, candidate: GeometricMoveCandidate) => {
    const matches = index.get(entity);
    if (matches) matches.push(candidate);
    else index.set(entity, [candidate]);
  };
  for (const candidate of candidates) {
    add(bySource, candidate.pair.from, candidate);
    add(byTarget, candidate.pair.to, candidate);
  }
  // Independent components have independent costs. A survey-scale displacement in
  // one component must not erase the difference between millimetre costs in another.
  const visitedSources = new Set<CadEntity>(), visitedTargets = new Set<CadEntity>();
  const selected: GeometricMoveCandidate[] = [];
  let incomplete = false;
  for (const start of bySource.keys()) {
    if (visitedSources.has(start)) continue;
    const sources = [start];
    const component: GeometricMoveCandidate[] = [];
    let targetCount = 0;
    visitedSources.add(start);
    for (const source of sources) {
      for (const candidate of bySource.get(source)!) {
        component.push(candidate);
        const target = candidate.pair.to;
        if (visitedTargets.has(target)) continue;
        visitedTargets.add(target);
        targetCount++;
        for (const { pair: { from } } of byTarget.get(target)!) {
          if (visitedSources.has(from)) continue;
          visitedSources.add(from);
          sources.push(from);
        }
      }
    }
    if (sources.length * targetCount > MAX_GEOMETRIC_MOVE_WORK) incomplete = true;
    else selected.push(...assignGeometricMoves(component, reverseOnTie));
  }
  return { matches: selected, incomplete };
}

type BlockMoveClass = {
  id: number;
  shapeKey: string;
  values: Float64Array;
};

function localizedBlockMove(entity: CadEntity, doc: CadDocument, offLayers?: ReadonlySet<string>) {
  if (entity.type !== 'insert' || !Number.isFinite(entity.position.x) || !Number.isFinite(entity.position.y)) return undefined;
  const dx = -entity.position.x, dy = -entity.position.y;
  const atOrigin = translateEntity(entity, dx, dy);
  const signature = compareSignature(atOrigin, doc, offLayers) as Record<string, unknown>;
  let exact = true;
  const values: number[] = [];
  // Keep the structure and discrete fields, including attribute values, in the key.
  // The key also fixes the order of the numeric fields for the tolerance checks.
  const shapeKey = JSON.stringify(signature, function (this: unknown, name, value: unknown) {
    if (COMPARE_IGNORED_KEYS.has(name)) return undefined;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) exact = false;
      values.push(value);
      return 0;
    }
    if (value === undefined && Array.isArray(this)) exact = false;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const fields = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(fields).sort().map((field) => [field, fields[field]]));
    }
    return value;
  });
  if (!exact) return undefined;
  return { key: shapeKey + '\n' + values.join(','), shapeKey, values };
}

function findGeometricMoveMatches(
  onlyInA: CadEntity[], onlyInB: CadEntity[], docA: CadDocument, docB: CadDocument,
  tol: number, offLayers?: ReadonlySet<string>, handleMode: 'any' | 'mixed' = 'any',
): GeometricMoveSearch {
  if (!onlyInA.length || !onlyInB.length) return { matches: [], incomplete: false };
  // Compare rendered block geometry in local coordinates and reuse the measured
  // difference for each pair of block shapes, including slightly different ones.
  const blockClasses = new Map<string, BlockMoveClass>();
  const classifyBlock = (entity: CadEntity, doc: CadDocument): BlockMoveClass | undefined => {
    const block = localizedBlockMove(entity, doc, offLayers);
    if (!block) return undefined;
    const existing = blockClasses.get(block.key);
    if (existing) return existing;
    const next = { id: blockClasses.size, shapeKey: block.shapeKey, values: Float64Array.from(block.values) };
    blockClasses.set(block.key, next);
    return next;
  };
  let maxCoordinate = 0;
  const prepare = (entities: CadEntity[], doc: CadDocument) => entities.flatMap((entity) => {
    const point = movePoint(entity, doc);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return [];
    maxCoordinate = Math.max(maxCoordinate, Math.abs(point.x), Math.abs(point.y));
    return [{ entity, point, hasHandle: Boolean(drawingHandle(entity)), blockClass: classifyBlock(entity, doc) }];
  });
  const sources = prepare(onlyInA, docA);
  const targets = prepare(onlyInB, docB).map((prepared) => ({
    ...prepared, signature: compareSignature(prepared.entity, docB, offLayers),
  }));
  // The maximum coordinate difference is bounded by twice the largest absolute coordinate.
  const maxPairTolerance = Math.max(tol, maxCoordinate * (Number.EPSILON * 16));
  const blockDifferences = new Map<number, Map<number, number>>();
  const blockDifference = (a: BlockMoveClass, b: BlockMoveClass): number => {
    if (a === b) return 0;
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    let row = blockDifferences.get(first.id);
    if (!row) {
      row = new Map();
      blockDifferences.set(first.id, row);
    }
    let distance = row.get(second.id);
    if (distance === undefined) {
      distance = requiredNumericTolerance(first.values, second.values, maxPairTolerance);
      row.set(second.id, distance);
    }
    return distance;
  };
  const targetsByFamily = new Map<string, typeof targets>();
  const targetsByBlock = new Map<string, typeof targets>();
  const unclassifiedByFamily = new Map<string, typeof targets>();
  const addTarget = (index: Map<string, typeof targets>, key: string, target: typeof targets[number]) => {
    const group = index.get(key);
    if (group) group.push(target);
    else index.set(key, [target]);
  };
  for (const target of targets) {
    const family = moveFamily(target.entity);
    addTarget(targetsByFamily, family, target);
    if (target.blockClass) addTarget(targetsByBlock, target.blockClass.shapeKey, target);
    else addTarget(unclassifiedByFamily, family, target);
  }
  const candidates: GeometricMoveCandidate[] = [];
  let inspected = 0, geometryChecks = 0;
  for (const { entity, point: from, hasHandle, blockClass: sourceBlock } of sources) {
    const family = moveFamily(entity);
    const groups = sourceBlock
      ? [targetsByBlock.get(sourceBlock.shapeKey), unclassifiedByFamily.get(family)]
      : [targetsByFamily.get(family)];
    for (const group of groups) {
      if (!group) continue;
      for (const { entity: target, point: to, signature, hasHandle: targetHasHandle, blockClass } of group) {
        // Bound both the cheap scan and the full checks, after grouping compatible objects.
        if (++inspected > MAX_GEOMETRIC_MOVE_WORK * 4) return { matches: [], incomplete: true };
        if (handleMode === 'mixed' && hasHandle === targetHasHandle) continue;
        const dx = to.x - from.x, dy = to.y - from.y;
        const distance = Math.hypot(dx, dy);
        if (!Number.isFinite(distance) || distance <= tol) continue;
        if (sourceBlock && blockClass && entity.type === 'insert' && target.type === 'insert') {
          const scale = Math.max(Math.abs(from.x), Math.abs(from.y), Math.abs(to.x), Math.abs(to.y), Math.abs(dx), Math.abs(dy));
          const allowed = Math.max(tol, scale * Number.EPSILON * 8);
          if (Math.abs(entity.rotation - target.rotation) > allowed ||
              Math.abs(entity.scaleX - target.scaleX) > allowed ||
              Math.abs(entity.scaleY - target.scaleY) > allowed) continue;
          if (++geometryChecks > MAX_GEOMETRIC_MOVE_WORK) return { matches: [], incomplete: true };
          if (blockDifference(sourceBlock, blockClass) <= allowed) {
            candidates.push({ pair: { from: entity, to: target, dx, dy }, from, to, distance });
          }
          continue;
        }
        if (++geometryChecks > MAX_GEOMETRIC_MOVE_WORK) return { matches: [], incomplete: true };
        const pair = movedPair(entity, target, dx, dy, docA, to, signature, tol, offLayers);
        if (pair) candidates.push({ pair, from, to, distance });
      }
    }
  }
  const result = assignIndependentMoves(candidates, docA.id > docB.id);
  result.matches.sort((a, b) => orderPoints(a.from, b.from) || orderPoints(a.to, b.to));
  return result;
}

/**
 * Objects that are surely the same object, changed in one property (sammenlign-retning-01). The rule for "the same":
 *  - same object type, and everything the comparison looks at is equal except exactly one property:
 *    the radius of a circle or arc (same centre and angles), the text of a text, the layer of an object (not a
 *    block), or one end of a line that keeps its other end and its direction (the length changed), or a dimension
 *    that keeps one of its two measured points and shows another value (sammenlign-panel-01: 200 → 220);
 *  - and that pair is the only candidate on BOTH sides: one removed and one added object, nothing else that fits.
 * Anything in doubt (two candidates, a block, two properties changed at once, a change and a move together) stays
 * removed + added: a wrong pair would be worse than an unexplained one.
 */
function findChangedPairs(
  onlyInA: readonly CadEntity[], onlyInB: readonly CadEntity[], sigOf: (e: CadEntity) => unknown, tol: number,
  docA: CadDocument, docB: CadDocument,
): DwgCompareChangedPair[] {
  if (!onlyInA.length || !onlyInB.length) return [];
  const step = Math.max(tol, 1e-9);
  // A key of everything except the varying property. Numbers on a grid of the tolerance: values that round apart
  // only miss a pair, they never create one; the pair is then checked with the tolerance itself.
  const keyWithout = (e: CadEntity, drop: readonly string[]) => {
    const sig = { ...(sigOf(e) as Record<string, unknown>) };
    for (const k of drop) delete sig[k];
    return e.type + '\0' + JSON.stringify(sig, (name, value: unknown) => {
      if (COMPARE_IGNORED_KEYS.has(name)) return undefined;
      if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value / step) : String(value);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const fields = value as Record<string, unknown>;
        return Object.fromEntries(Object.keys(fields).sort().map((field) => [field, fields[field]]));
      }
      return value;
    });
  };
  const same = (a: CadEntity, b: CadEntity, drop: readonly string[]) => {
    const sa = { ...(sigOf(a) as Record<string, unknown>) }, sb = { ...(sigOf(b) as Record<string, unknown>) };
    for (const k of drop) { delete sa[k]; delete sb[k]; }
    return equal(sa, sb, tol);
  };
  type Candidate = DwgCompareChangedPair;
  const candidates: Candidate[] = [];
  const rule = (
    kind: DwgCompareChangeKind, drop: readonly string[], applies: (e: CadEntity) => boolean,
    pair: (a: CadEntity, b: CadEntity) => Candidate | undefined, keyExtra: (e: CadEntity) => string = () => '',
  ) => {
    const buckets = new Map<string, { a: CadEntity[]; b: CadEntity[] }>();
    const add = (e: CadEntity, side: 'a' | 'b') => {
      if (!applies(e)) return;
      const key = keyWithout(e, drop) + keyExtra(e);
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = { a: [], b: [] }));
      bucket[side].push(e);
    };
    for (const e of onlyInA) add(e, 'a');
    for (const e of onlyInB) add(e, 'b');
    for (const { a, b } of buckets.values()) {
      if (a.length !== 1 || b.length !== 1 || !same(a[0], b[0], drop)) continue;
      const found = pair(a[0], b[0]);
      if (found) candidates.push({ ...found, kind });
    }
  };
  const differs = (x: number, y: number) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) > tol;
  rule('radius', ['radius'], (e) => e.type === 'circle' || e.type === 'arc', (a, b) => {
    const ra = (a as { radius: number }).radius, rb = (b as { radius: number }).radius;
    return differs(ra, rb) ? { from: a, to: b, kind: 'radius', valueA: ra, valueB: rb } : undefined;
  });
  rule('text', ['text'], (e) => e.type === 'text' || e.type === 'mtext' || e.type === 'arctext', (a, b) => {
    const ta = String((a as { text?: unknown }).text ?? ''), tb = String((b as { text?: unknown }).text ?? '');
    return ta !== tb ? { from: a, to: b, kind: 'text', valueA: ta, valueB: tb } : undefined;
  });
  // Not blocks: their parts on layer "0" take the block's layer, so a layer change changes what they show.
  rule('layer', ['layer', '__resolvedColor'], (e) => e.type !== 'insert', (a, b) =>
    a.layer.toLowerCase() !== b.layer.toLowerCase() ? { from: a, to: b, kind: 'layer', valueA: a.layer, valueB: b.layer } : undefined);
  // A line keeps one end and its direction while the other end moves along it: its length changed.
  const lengthPair = (fixed: 'p1' | 'p2') => (a: CadEntity, b: CadEntity): Candidate | undefined => {
    if (a.type !== 'line' || b.type !== 'line') return undefined;
    const free = fixed === 'p1' ? 'p2' : 'p1';
    const o = a[fixed];
    const ua = { x: a[free].x - o.x, y: a[free].y - o.y }, ub = { x: b[free].x - o.x, y: b[free].y - o.y };
    const la = Math.hypot(ua.x, ua.y), lb = Math.hypot(ub.x, ub.y);
    if (la <= tol || lb <= tol || !differs(la, lb)) return undefined;
    const cross = Math.abs(ua.x * ub.y - ua.y * ub.x) / (la * lb), dot = (ua.x * ub.x + ua.y * ub.y) / (la * lb);
    if (dot <= 0 || cross > 1e-9) return undefined;
    return { from: a, to: b, kind: 'length', valueA: la, valueB: lb };
  };
  rule('length', ['p2'], (e) => e.type === 'line', lengthPair('p1'));
  rule('length', ['p1'], (e) => e.type === 'line', lengthPair('p2'), () => '\0end');
  // A dimension that keeps one measured point and shows another value: the same dimension, measuring something
  // else now. Everything but its points (and an override text) must match; the shown values must differ.
  const dimLabel = (e: CadEntity, d: CadDocument) => {
    if (e.type !== 'dimension') return '';
    try { return computeDimensionGeometry(e, d).label; } catch { return ''; }
  };
  const dimPoints = ['p1', 'p2', 'p3', 'textPos', 'userTextPos', 'jogPoint', 'breaks', 'textOverride'];
  const keepsPoint = (k: 'p1' | 'p2') => (e: CadEntity) => {
    const p = e.type === 'dimension' ? e[k] : undefined;
    return p ? `\0${k}:${Math.round(p.x / step)},${Math.round(p.y / step)}` : '';
  };
  const dimensionPair = (a: CadEntity, b: CadEntity): Candidate | undefined => {
    const la = dimLabel(a, docA), lb = dimLabel(b, docB);
    return la && lb && la !== lb ? { from: a, to: b, kind: 'dimension', valueA: la, valueB: lb } : undefined;
  };
  rule('dimension', dimPoints, (e) => e.type === 'dimension', dimensionPair, keepsPoint('p1'));
  rule('dimension', dimPoints, (e) => e.type === 'dimension', dimensionPair, keepsPoint('p2'));
  // The same pair found by two rules (a dimension that keeps both points) is one change.
  const unique = new Map<string, Candidate>();
  for (const c of candidates) unique.set(`${c.from.id}\0${c.to.id}\0${c.kind}`, c);
  // An object that two rules pair with different partners (or twice) is in doubt: keep it out.
  const uses = new Map<CadEntity, number>();
  for (const c of unique.values()) for (const e of [c.from, c.to]) uses.set(e, (uses.get(e) ?? 0) + 1);
  return [...unique.values()].filter((c) => uses.get(c.from) === 1 && uses.get(c.to) === 1);
}

/** True when two objects are the same drawing content (ignores internal ids and DXF handles). */
export function entitiesEquivalent(a: CadEntity, docA: CadDocument, b: CadEntity, docB: CadDocument, tol = 1e-6, offLayers?: ReadonlySet<string>): boolean {
  return a.type === b.type && equal(compareSignature(a, docA, offLayers), compareSignature(b, docB, offLayers), tol);
}
export function compareDrawings(docA: CadDocument, docB: CadDocument, tol = 1e-6, opts: DwgCompareOptions = {}): DwgCompareResult {
  const used = new Set<number>();
  let skippedHidden = 0;
  // A layer that is off in EITHER drawing is skipped on both sides: turning "Furniture" off in one drawing
  // must not report all furniture of the other drawing as added.
  const offLayers = new Set<string>();
  if (opts.skipHiddenLayers) for (const d of [docA, docB]) for (const l of d.layers) if (!l.visible || l.frozen) offLayers.add(l.name.toLowerCase());
  const shown = (e: CadEntity, d: CadDocument) => isEntityVisible(e, d) && !offLayers.has(String(e.layer).toLowerCase());
  // Change clouds saved by an earlier comparison (layer REVISION_CLOUDS) are notes about the drawing, not part of it:
  // comparing again must not list them as added objects or cloud them again.
  const keep = (e: CadEntity, d: CadDocument) => !isRevisionCloudLayer(String(e.layer)) && (!opts.skipHiddenLayers || shown(e, d) || (skippedHidden++, false));
  const withClouds = (d: CadDocument) => d.layers.some((l) => isRevisionCloudLayer(l.name));
  const entsA = opts.skipHiddenLayers || withClouds(docA) ? docA.entities.filter((e) => keep(e, docA)) : docA.entities;
  const entsB = opts.skipHiddenLayers || withClouds(docB) ? docB.entities.filter((e) => keep(e, docB)) : docB.entities;
  const offOrNone = opts.skipHiddenLayers ? offLayers : undefined;
  // Block definitions with their children on off layers hidden: a nested block placed on an off layer then
  // drops out together with its content. Children on layer "0" inherit the layer of the insert around them,
  // so they stay (the resolved child carries that layer and is checked then). Hidden, not removed, so
  // visibility-state indices of dynamic blocks still point at the same children.
  const withoutOffInBlocks = (d: CadDocument): CadDocument => (offOrNone ? hideBlockPartsOnLayers(d, offOrNone) : d);
  const cmpA = withoutOffInBlocks(docA), cmpB = withoutOffInBlocks(docB);
  const sigA = entsA.map((a) => compareSignature(a, cmpA, offOrNone));
  const sigB = entsB.map((b) => compareSignature(b, cmpB, offOrNone));
  const unchangedMatches = new Map<number, number>();
  const handleCandidates: IndexedMove[] = [];
  const matchedMoves = new Map<CadEntity, DwgCompareMovedPair>();
  const equalInPlace = (a: number, b: number) => equal(sigA[a], sigB[b], Math.max(0, tol));
  const moveTolerance = Math.max(tol, 1e-9);
  const sharedDrawing = Boolean(docA.id && docA.id === docB.id);
  const rawHandlesA = opts.detectMoves && !sharedDrawing ? uniqueAddresses(docA.entities, drawingHandle) : new Map<string, number | null>();
  const rawHandlesB = opts.detectMoves && !sharedDrawing ? uniqueAddresses(docB.entities, drawingHandle) : new Map<string, number | null>();
  const hasDxfHandles = rawHandlesA.size > 0 || rawHandlesB.size > 0;
  if (opts.detectMoves) {
    // Desk2D projects preserve object IDs across Save As. Separate DXF imports can reallocate handles.
    const address = sharedDrawing ? (entity: CadEntity) => entity.id : drawingHandle;
    const addressesB = uniqueAddresses(entsB, address);
    for (const [key, i] of uniqueAddresses(entsA, address)) {
      const j = addressesB.get(key);
      if (i == null || j == null) continue;
      if (!sharedDrawing && (rawHandlesA.get(key) == null || rawHandlesB.get(key) == null)) continue;
      if (equalInPlace(i, j)) {
        unchangedMatches.set(i, j);
        used.add(j);
        continue;
      }
      const a = entsA[i], b = entsB[j];
      const ca = movePoint(a, cmpA), cb = movePoint(b, cmpB);
      if (!ca || !cb) continue;
      const pair = movedPair(a, b, cb.x - ca.x, cb.y - ca.y, cmpA, cb, sigB[j], moveTolerance, offOrNone);
      if (!pair) continue;
      if (sharedDrawing) {
        matchedMoves.set(a, pair);
        used.add(j);
      } else {
        handleCandidates.push({ a: i, b: j, pair });
      }
    }
  }
  const matchAtSamePosition = () => {
    for (let i = 0; i < entsA.length; i++) {
      if (unchangedMatches.has(i) || matchedMoves.has(entsA[i])) continue;
      const j = sigB.findIndex((_, n) => !used.has(n) && equalInPlace(i, n));
      if (j >= 0) {
        unchangedMatches.set(i, j);
        used.add(j);
      }
    }
  };
  matchAtSamePosition();
  const { confirmed, disputed, protectedPositions } = displacedHandleMoves(
    handleCandidates, unchangedMatches, entsA, entsB, docA, docB, rawHandlesA, rawHandlesB, moveTolerance,
  );
  const needsDxfIdentityChoice = disputed.length > 0 && !opts.dxfIdentity;
  const trustedMoves = opts.dxfIdentity === 'handles' ? [...confirmed, ...disputed] : opts.dxfIdentity === 'positions' ? [] : confirmed;
  if (trustedMoves.length > 0) {
    const movedInB = new Set(trustedMoves.map(({ b }) => b));
    for (const { pair } of trustedMoves) matchedMoves.set(pair.from, pair);
    used.clear();
    for (const j of movedInB) used.add(j);
    let displaced = false;
    for (const [i, j] of unchangedMatches) {
      if (matchedMoves.has(entsA[i]) || movedInB.has(j)) {
        unchangedMatches.delete(i);
        displaced = true;
      } else {
        used.add(j);
      }
    }
    if (displaced) matchAtSamePosition();
  }
  const unchanged = entsA.filter((_, i) => unchangedMatches.has(i));
  const onlyInA = entsA.filter((a, i) => !unchangedMatches.has(i) && !matchedMoves.has(a));
  let onlyInB = entsB.filter((_,i) => !used.has(i));
  let removed = onlyInA;
  let moved: DwgCompareMovedPair[] | undefined;
  let possibleDxfSaveMove: DwgCompareResult['possibleDxfSaveMove'];
  let possibleDxfSaveMoves: DwgCompareResult['possibleDxfSaveMoves'];
  let moveMatchingIncomplete = false;
  if (opts.detectMoves) {
    const canMatchByProximity = (entity: CadEntity) => !protectedPositions.has(entity) && (!hasDxfHandles || Boolean(drawingHandle(entity)));
    const positionSearch = sharedDrawing || opts.dxfIdentity === 'handles' ? undefined : findGeometricMoveMatches(
      onlyInA.filter(canMatchByProximity), onlyInB.filter(canMatchByProximity), cmpA, cmpB, moveTolerance, offOrNone,
    );
    const movedByPosition = positionSearch?.matches.map(({ pair }) => pair) ?? [];
    moveMatchingIncomplete = positionSearch?.incomplete ?? false;
    if (hasDxfHandles && !needsDxfIdentityChoice && !moveMatchingIncomplete &&
        (onlyInA.some((e) => !drawingHandle(e)) || onlyInB.some((e) => !drawingHandle(e)))) {
      const pairedA = new Set(movedByPosition.map((pair) => pair.from));
      const pairedB = new Set(movedByPosition.map((pair) => pair.to));
      const { matches, incomplete } = findGeometricMoveMatches(
        onlyInA.filter((e) => !pairedA.has(e) && !protectedPositions.has(e)),
        onlyInB.filter((e) => !pairedB.has(e) && !protectedPositions.has(e)),
        cmpA, cmpB, moveTolerance, offOrNone, 'mixed',
      );
      moveMatchingIncomplete = incomplete;
      if (!incomplete) {
        if (matches.length === 1) possibleDxfSaveMove = { from: matches[0].from, to: matches[0].to };
        else if (matches.length > 1) possibleDxfSaveMoves = matches.map(({ from, to }) => ({ from, to }));
        if (opts.matchDxfSaveMove === true) for (const match of matches) movedByPosition.push(match.pair);
      }
    }
    const fromIds = new Set(movedByPosition.map((m) => m.from)), toIds = new Set(movedByPosition.map((m) => m.to));
    removed = onlyInA.filter((e) => !fromIds.has(e));
    onlyInB = onlyInB.filter((e) => !toIds.has(e));
    for (const pair of movedByPosition) matchedMoves.set(pair.from, pair);
    moved = entsA.flatMap((a) => { const pair = matchedMoves.get(a); return pair ? [pair] : []; });
  }
  let changed: DwgCompareChangedPair[] | undefined;
  // Not while the move matching is unfinished or a DXF match is still to be chosen: those objects are unsettled.
  if (opts.detectChanges && !moveMatchingIncomplete && !needsDxfIdentityChoice) {
    const indexA = new Map(entsA.map((e, i) => [e, i])), indexB = new Map(entsB.map((e, i) => [e, i]));
    const sigOf = (e: CadEntity) => { const i = indexA.get(e); return i !== undefined ? sigA[i] : sigB[indexB.get(e)!]; };
    changed = findChangedPairs(removed, onlyInB, sigOf, Math.max(0, tol), cmpA, cmpB);
    const fromA = new Set(changed.map((c) => c.from)), toB = new Set(changed.map((c) => c.to));
    removed = removed.filter((e) => !fromA.has(e));
    onlyInB = onlyInB.filter((e) => !toB.has(e));
    changed.sort((p, q) => (indexA.get(p.from) ?? 0) - (indexA.get(q.from) ?? 0));
  }
  const changeBoxes: Record<string, ChangeBox> = {};
  // Keyed per side ("A:id" / "B:id"): revisions saved from the same file share object ids.
  // A block's box covers only what is shown: children on ignored (off) layers do not widen clouds or zoom.
  const shownBBox = (e: CadEntity, d: CadDocument) => {
    if (e.type !== 'insert' || !offOrNone) return entityBBox(e, d);
    const kids = resolveDynamicInsertEntities(e, d, { applyLayerVisibility: false }).filter((c) => c.visible !== false && !offOrNone.has(String(c.layer).toLowerCase()));
    if (kids.length === 0) return entityBBox(e, d);
    const bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const c of kids) { const k = entityBBox(c, d); bb.minX = Math.min(bb.minX, k.minX); bb.minY = Math.min(bb.minY, k.minY); bb.maxX = Math.max(bb.maxX, k.maxX); bb.maxY = Math.max(bb.maxY, k.maxY); }
    return [bb.minX, bb.minY, bb.maxX, bb.maxY].every(Number.isFinite) ? bb : entityBBox(e, d);
  };
  const box = (e: CadEntity, d: CadDocument, side: 'A' | 'B') => { const b = shownBBox(e, d); const cb = { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }; changeBoxes[`${side}:${e.id}`] = cb; return cb; };
  const cloudParts: Record<string, ChangeBox[]> = {};
  const object = (e: CadEntity, d: CadDocument, side: 'A' | 'B') => { const parts = objectCloudParts(e, d, box(e, d, side)); cloudParts[`${side}:${e.id}`] = parts; return parts; };
  const pair = (c: DwgCompareChangedPair) => {
    const parts = changedPairCloudParts(c.kind, c.from, c.to, cmpA, cmpB, box(c.from, cmpA, 'A'), box(c.to, cmpB, 'B'));
    cloudParts[`A:${c.from.id}`] = [];
    cloudParts[`B:${c.to.id}`] = parts;
    return parts;
  };
  const boxes = [
    ...removed.flatMap(e => object(e, cmpA, 'A')),
    ...onlyInB.flatMap(e => object(e, cmpB, 'B')),
    ...(moved ?? []).flatMap((m) => [...object(m.from, cmpA, 'A'), ...object(m.to, cmpB, 'B')]),
    ...(changed ?? []).flatMap(pair),
  ];
  const revClouds = changeCloudsFromBoxes(boxes, tol);
  const movedPart = (moved ? `, ${moved.length} moved` : '') + (changed ? `, ${changed.length} changed` : '');
  const hiddenPart = opts.skipHiddenLayers && skippedHidden > 0 ? ` (${skippedHidden} on hidden layers ignored)` : '';
  const incompletePart = moveMatchingIncomplete ? ' (move matching incomplete)' : '';
  return {
    onlyInA: removed,
    onlyInB,
    unchanged,
    revClouds,
    summary: `${removed.length} removed, ${onlyInB.length} added${movedPart}, ${unchanged.length} unchanged${hiddenPart}${incompletePart}`,
    ...(moved ? { moved } : {}),
    ...(changed ? { changed } : {}),
    ...(needsDxfIdentityChoice ? { needsDxfIdentityChoice: true } : {}),
    ...(possibleDxfSaveMove ? { possibleDxfSaveMove } : {}),
    ...(possibleDxfSaveMoves ? { possibleDxfSaveMoves } : {}),
    ...(moveMatchingIncomplete ? { moveMatchingIncomplete: true } : {}),
    ...(opts.skipHiddenLayers ? { skippedHidden } : {}),
    comparedBlocks: docB.blocks,
    ...(cmpB !== docB ? { shownBlocks: cmpB.blocks } : {}),
    ...(offOrNone && offOrNone.size > 0 ? { ignoredLayers: [...offOrNone] } : {}),
    comparedLayers: docB.layers,
    changeBoxes,
    cloudParts,
  };
}
/** Counts of a compare result read in the chosen direction (older → newer): what the result card and the CSV show. */
export interface DwgCompareCounts {
  removed: number; added: number; moved: number; changed: number; unchanged: number;
  changedByKind: Record<DwgCompareChangeKind, number>;
}
export function compareResultCounts(res: DwgCompareResult, currentIsNewer: boolean): DwgCompareCounts {
  const changedByKind: Record<DwgCompareChangeKind, number> = { radius: 0, length: 0, text: 0, layer: 0, dimension: 0 };
  for (const c of res.changed ?? []) changedByKind[c.kind]++;
  return {
    removed: currentIsNewer ? res.onlyInB.length : res.onlyInA.length,
    added: currentIsNewer ? res.onlyInA.length : res.onlyInB.length,
    moved: res.moved?.length ?? 0,
    changed: res.changed?.length ?? 0,
    unchanged: res.unchanged.length,
    changedByKind,
  };
}
export function importCompareEntities(targetDoc: CadDocument, entitiesToImport: readonly CadEntity[]): CadDocument { return {...targetDoc, entities:[...targetDoc.entities,...entitiesToImport.map(e=>({...structuredClone(e),id:createId()}))]}; }
export interface CountItem {
  key: string; kind: 'block' | 'entityType';
  /** All copies: for a block the ones in the drawing plus the ones inside other blocks. */
  count: number;
  /** The objects placed in the drawing (or the selection). */
  entityIds: string[]; warning?: string; /** Plain-language name, e.g. "Line" or "Block STOL". */ label?: string;
  /** Block copies placed in the drawing (or the selection). */
  looseCount?: number;
  /** Block copies inside other blocks (all levels). */
  nestedCount?: number;
  /** Objects in the drawing that hold the nested copies: a click selects them with the loose copies. */
  hostIds?: string[];
  /** Names of those blocks. */
  hostNames?: string[];
}
/** Inserts of the same block stacked on the exact same spot: `keepId` stays, `extraIds` are the copies on top. */
export interface CountDuplicateGroup { blockName: string; position: Point2D; keepId: string; extraIds: string[] }
const FRIENDLY_TYPE_NAMES: Record<string, string> = {
  line: 'Line', polyline: 'Polyline', circle: 'Circle', arc: 'Arc', ellipse: 'Ellipse', spline: 'Spline', point: 'Point',
  text: 'Text', mtext: 'Multiline text', arctext: 'Arc text', dimension: 'Dimension', leader: 'Leader', hatch: 'Hatch',
  gradient: 'Gradient fill', table: 'Table', insert: 'Block', image: 'Image', xref: 'External reference', xline: 'Construction line',
  ray: 'Ray', donut: 'Donut', solid: 'Solid fill', wipeout: 'Wipeout', region: 'Region', tolerance: 'Tolerance frame',
};
/** Plain-language object type name for reports, tables and dialogs ("polyline" → "Polyline"). */
export function friendlyEntityTypeName(type: string): string {
  return FRIENDLY_TYPE_NAMES[type] ?? (type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Object');
}
export interface CountOptions { /** Count only these objects (noun-first selection). */ ids?: ReadonlySet<string> }
export function countDrawingObjects(doc: CadDocument, opts: CountOptions = {}): { items: CountItem[]; totalObjects: number; warnings: string[]; duplicates: CountDuplicateGroup[]; /** Blocks that contain themselves through other blocks. */ rings: string[] } {
  const map = new Map<string,CountItem>(), warnings: string[] = [];
  const visibleEnts = doc.entities.filter((e) => (!opts.ids || opts.ids.has(e.id)) && isEntityVisible(e, doc));
  const stacks = new Map<string, CadEntity[]>();
  for (const e of visibleEnts) {
    const kind=e.type==='insert'?'block':'entityType', key=e.type==='insert'?e.blockName:e.type, mapKey=kind+':'+key;
    let item=map.get(mapKey);
    if (!item) { item={key,kind,count:0,entityIds:[],label:e.type==='insert'?`Block ${e.blockName}`:friendlyEntityTypeName(e.type)}; map.set(mapKey,item); }
    item.count++; item.entityIds.push(e.id);
    if (e.type==='insert') {
      if (!e.scaleX || !e.scaleY) { item.warning = item.warning?.includes('zero scale') ? item.warning : [item.warning, 'zero scale'].filter(Boolean).join(', '); warnings.push(`Block ${e.blockName} at (${fmtNum(e.position.x)}, ${fmtNum(e.position.y)}) has zero scale and is invisible.`); }
      const stackKey = `${e.blockName}|${Math.round(e.position.x*1e6)}|${Math.round(e.position.y*1e6)}`;
      const list = stacks.get(stackKey); if (list) list.push(e); else stacks.set(stackKey, [e]);
    }
  }
  const duplicates: CountDuplicateGroup[] = [];
  // Same block on the same spot is only a copy when everything else matches too (layer, scale, rotation,
  // attributes, dynamic values …); variants such as a rotated chair or another item number are kept.
  const exactGroups: CadEntity[][] = [];
  for (const list of stacks.values()) {
    if (list.length < 2) continue;
    const classes: CadEntity[][] = [];
    for (const e of list) {
      const c = classes.find((k) => entitiesEquivalent(k[0], doc, e, doc));
      if (c) c.push(e); else classes.push([e]);
    }
    for (const c of classes) if (c.length >= 2) exactGroups.push(c);
  }
  for (const list of exactGroups) {
    const first = list[0] as Extract<CadEntity, { type: 'insert' }>;
    duplicates.push({ blockName: first.blockName, position: { ...first.position }, keepId: first.id, extraIds: list.slice(1).map((e) => e.id) });
    const item = map.get('block:' + first.blockName);
    if (item) item.warning = item.warning?.includes('stacked copies') ? item.warning : [item.warning, 'stacked copies'].filter(Boolean).join(', ');
    warnings.push(`${list.length} × block ${first.blockName} lie exactly on top of each other at (${fmtNum(first.position.x)}, ${fmtNum(first.position.y)}) — probably an accidental copy.`);
  }
  // Blocks inside other blocks (count-blokke-i-blokke-01): the shared count, also used by the parts list.
  const nested = countBlocksWithNested(doc, visibleEnts.filter((e): e is InsertEntity => e.type === 'insert'));
  for (const r of nested.rows.values()) {
    const mapKey = 'block:' + r.name;
    let item = map.get(mapKey);
    if (!item) { item = { key: r.name, kind: 'block', count: 0, entityIds: [], label: `Block ${r.name}` }; map.set(mapKey, item); }
    item.count = r.loose + r.nested;
    item.looseCount = r.loose;
    item.nestedCount = r.nested;
    item.hostIds = r.hostIds;
    item.hostNames = r.hostNames;
  }
  for (const name of nested.rings) warnings.push(`Block ${name} contains itself through other blocks. Each copy is counted once; the loop is not followed.`);
  return {items:[...map.values()],totalObjects:visibleEnts.length,warnings,duplicates,rings:nested.rings};
}
function fmtNum(v: number): string { return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '?'; }
function table(doc: CadDocument, position: Point2D, cells: string[][]): TableEntity { const cols=cells[0]?.length ?? 0, h=doc.settings.textHeight || 1; return {id:createId(),type:'table',layer:doc.currentLayer,color:'BYLAYER',linetype:'BYLAYER',lineweight:-1,ltscale:1,position:{...position},rows:cells.length,cols,colWidths:Array(cols).fill(h*10),rowHeights:Array(cells.length).fill(h*2),cells,textHeight:h}; }
export function createCountTableEntity(doc: CadDocument, position: Point2D, opts: CountOptions = {}): TableEntity {
  const items = countDrawingObjects(doc, opts).items;
  // With blocks inside other blocks the table shows where the copies are, as the dialog does.
  const split = items.some((i) => (i.nestedCount ?? 0) > 0);
  const head = split ? ['Item', 'Kind', 'Qty', 'In the drawing', 'Inside other blocks'] : ['Item', 'Kind', 'Qty'];
  return table(doc, position, [head, ...items.map((i) => {
    const cells = [i.kind === 'block' ? i.key : (i.label ?? friendlyEntityTypeName(i.key)), i.kind === 'block' ? 'Block' : 'Object', String(i.count)];
    return split ? [...cells, String(i.looseCount ?? i.count), String(i.nestedCount ?? 0)] : cells;
  })]);
}
export interface DataExtractionRow { id:string; type:string; layer:string; color:string; length:number; area:number; blockName:string; text:string; x:number; y:number; attributes:string }
const columns: (keyof DataExtractionRow)[]=['id','type','layer','color','length','area','blockName','text','x','y','attributes'];
export function extractDrawingData(doc: CadDocument, filterTypes?: EntityType[]): DataExtractionRow[] {
  return doc.entities
    .filter((e) => !filterTypes || filterTypes.includes(e.type))
    .map((e) => {
      const m = getEntityMetrics(e, doc);
      const b = entityBBox(e, doc);
      const p = 'position' in e ? e.position : 'center' in e ? e.center : 'p1' in e ? e.p1 : { x: b.minX, y: b.minY };
      let attrJson = '';
      if (e.type === 'insert') {
        const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
        const attrs = blk
          ? Object.fromEntries(insertAttributeSlots(e, blk).filter((s) => s.shown).map((s) => [s.key, s.value]))
          : (e.attributes ?? {});
        attrJson = JSON.stringify(attrs);
      }
      return {
        id: e.id,
        type: e.type,
        layer: e.layer,
        color: e.color,
        length: m.length ?? m.perimeter ?? 0,
        area: m.area ?? 0,
        blockName: e.type === 'insert' ? e.blockName : '',
        text: 'text' in e ? e.text : '',
        x: p.x,
        y: p.y,
        attributes: attrJson,
      };
    });
}
export function dataExtractionToCsv(rows: readonly DataExtractionRow[]): string { const quote=(v:unknown)=>{const s=String(v); return /[",\r\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}; return [columns.join(','),...rows.map(r=>columns.map(k=>quote(r[k])).join(','))].join('\r\n'); }
export function dataExtractionToTable(rows: readonly DataExtractionRow[], doc: CadDocument, position: Point2D): TableEntity { return table(doc,position,[columns,...rows.map(r=>columns.map(k=>String(r[k])))]); }
/**
 * Check (and optionally repair) the drawing database. With `keepDegenerate`, objects that would be deleted
 * (empty/zero-length geometry, inserts of missing blocks) are reported but kept, so the UI can ask first.
 */
export function auditAndRecoverDocument(doc: CadDocument, fixErrors = false, opts: { keepDegenerate?: boolean } = {}): {doc:CadDocument; errorsFound:number; errorsFixed:number; issues:string[]} {
  const result=fixErrors ? structuredClone(doc) : doc, issues:string[]=[], ids=new Set<string>(); let fixed=0;
  const issue=(s:string, repair:()=>void)=>{issues.push(s); if(fixErrors){repair(); fixed++;}};
  if (!result.layers.some(l=>l.name==='0')) issue('Missing default layer 0',()=>result.layers.push(createDefaultLayers()[0]));
  const kept:CadEntity[]=[];
  for (const e of result.entities) { if(ids.has(e.id)) issue(`Duplicate id ${e.id}`,()=>{e.id=createId();}); ids.add(e.id);
    if(!result.layers.some(l=>l.name===e.layer)) {
      // Another letter case of an existing layer ("Walls" for WALLS) is that layer: correct the spelling, never move it to 0.
      const same=findTableName(result.layers.map(l=>l.name),e.layer);
      if(same!==undefined) issue(`${e.id}: layer ${e.layer} is spelled ${same}`,()=>{e.layer=same;});
      else issue(`${e.id}: missing layer ${e.layer}`,()=>{e.layer='0';});
    }
    const clean=(obj:unknown,path:string):void=>{ if(!obj || typeof obj!=='object') return; for(const [k,v] of Object.entries(obj)) { if(typeof v==='number'&&!Number.isFinite(v)) issue(`${e.id}: non-finite ${path}${k}`,()=>{(obj as Record<string,unknown>)[k]=0;}); else if(typeof v==='object') clean(v,`${path}${k}.`); } }; clean(e,'');
    if ((e.type==='circle'||e.type==='arc'||e.type==='arctext') && !(e.radius>0)) issue(`${e.id}: invalid radius`,()=>{e.radius=Math.max(Math.abs(e.radius),1e-6);});
    let remove=false; const drop=()=>{ if(opts.keepDegenerate) fixed--; else remove=true; }; if(e.type==='insert'&&!result.blocks[e.blockName]) issue(`${e.id}: missing block ${e.blockName}`,drop);
    if(e.type==='polyline'&&e.vertices.length<2 || e.type==='hatch'&&(!e.loops.length||e.loops.every(l=>l.length<3)) || e.type==='line'&&e.p1.x===e.p2.x&&e.p1.y===e.p2.y) issue(`${e.id}: empty or degenerate geometry`,drop);
    if(fixErrors && !remove) kept.push(e);
  } if(fixErrors) result.entities=kept; return {doc:fixErrors?result:doc,errorsFound:issues.length,errorsFixed:fixed,issues};
}
export interface QuickMeasureResult { cursor:Point2D; left?:{point:Point2D;dist:number}; right?:{point:Point2D;dist:number}; up?:{point:Point2D;dist:number}; down?:{point:Point2D;dist:number}; nearestSegmentAngleDeg?:number; enclosedArea?:number }
export function computeQuickMeasure(cursor: Point2D, doc: CadDocument): QuickMeasureResult {
  const result: QuickMeasureResult = { cursor: { ...cursor } };
  const rot = doc.ucs?.rotation ?? 0;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const dirs = [
    ['left', { x: -cosR, y: -sinR }],
    ['right', { x: cosR, y: sinR }],
    ['up', { x: -sinR, y: cosR }],
    ['down', { x: sinR, y: -cosR }],
  ] as const;
  let nearest = Infinity;
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    for (const prim of entityToPrimitives(e, doc)) {
      for (const [key, dir] of dirs) {
        for (const p of intersectPrimitives({ kind: 'ray', origin: cursor, dir }, prim)) {
          const d = Math.hypot(p.x - cursor.x, p.y - cursor.y);
          if (!result[key] || d < result[key]!.dist) result[key] = { point: p, dist: d };
          if (prim.kind === 'segment' && d < nearest) {
            nearest = d;
            result.nearestSegmentAngleDeg = Math.atan2(prim.p2.y - prim.p1.y, prim.p2.x - prim.p1.x) * 180 / Math.PI;
          }
        }
      }
    }
  }
  const sources: (CadEntity | null)[] = [];
  const loops = detectEnclosedLoops(doc, cursor, sources);
  if (loops?.length) result.enclosedArea = exactLoopsNetArea(doc, loops, sources);
  return result;
}
