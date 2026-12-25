import {
  add,
  angleBetweenPoints,
  arcSweepCCW,
  dist,
  distPointToSegment,
  dot,
  EPS,
  intersectPrimitives,
  isBBoxValid,
  lerp,
  midpoint,
  normalizeAngle,
  pointInPolygon,
  polarPoint,
  projectPointOnLine,
  scale,
  sub,
  TWO_PI,
} from '@geom/index';
import type { CurvePrimitive, Point2D } from '@geom/index';
import { freezeNonDefaultTableHandles, isEntityVisible, LAYER_HANDLE_PREFIX } from './colors';
import { remapDynamicVisibilityIndices } from './blockOps';
import { tableNameKey } from './tableNames';
import { isHostSharedLayer, xrefHasOwnLayers } from './xrefLayers';
import {
  clipEntitiesToPolygon,
  computeDimensionGeometry,
  createId,
  entityBBox,
  entityDistanceToPoint,
  entityToPrimitives,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  resolveInsertEntities,
} from './entityOps';
import type { SnapResult } from './snap';
import { MIN_CAMERA_ZOOM } from './types';
import type { CadDocument, CadEntity, Layer, LineEntity } from './types';
import { historyLine } from './historyMessage';

export type ExtendedSnapKind = 'extension' | 'parallel' | 'insertion';
export type ExtendedSnapResult = Omit<SnapResult, 'kind'> & { kind: ExtendedSnapKind };

export function midBetween2Points(p1: Point2D, p2: Point2D): Point2D {
  return midpoint(p1, p2);
}

export function fromOffsetPoint(base: Point2D, dx: number, dy: number): Point2D {
  return { x: base.x + dx, y: base.y + dy };
}

const SNAP_LABELS: Record<ExtendedSnapKind, string> = {
  extension: 'Extension',
  parallel: 'Parallel',
  insertion: 'Insertion',
};

export function resolveExtendedSnap(
  cursorWorld: Point2D,
  doc: CadDocument,
  zoom: number,
  basePoint?: Point2D | null,
  hoveredLine?: LineEntity | null,
): ExtendedSnapResult | null {
  const { osnapEnabled, osnapModes } = doc.settings;
  if (!osnapEnabled) return null;
  const { insertion, extension, parallel } = osnapModes;
  const cameraZoom = Math.max(zoom, MIN_CAMERA_ZOOM);
  let bestDistance = 14 / cameraZoom;
  let best: ExtendedSnapResult | null = null;
  const consider = (point: Point2D, kind: ExtendedSnapKind, guides: SnapResult['guides'] = []) => {
    const distance = dist(cursorWorld, point);
    if (distance > bestDistance || (best && distance === bestDistance)) return;
    bestDistance = distance;
    best = { point, kind, label: SNAP_LABELS[kind], guides };
  };

  const useIndex = isLargeDocumentForIndex(doc);
  const sceneIdx = useIndex ? getDocumentSceneIndex(doc) : null;

  if (insertion) {
    if (sceneIdx) {
      if (sceneIdx.insertionPointBvh) {
        sceneIdx.insertionPointBvh.forEachIntersecting(
          cursorWorld.x - bestDistance,
          cursorWorld.y - bestDistance,
          cursorWorld.x + bestDistance,
          cursorWorld.y + bestDistance,
          (entIdx) => {
            const entity = doc.entities[entIdx];
            if ('position' in entity && isEntityVisible(entity, doc)) consider(entity.position, 'insertion');
          },
        );
      }
    } else {
      for (const entity of doc.entities) {
        switch (entity.type) {
          case 'text':
          case 'mtext':
          case 'insert':
          case 'table':
          case 'xref':
          case 'tolerance':
            if (isEntityVisible(entity, doc)) consider(entity.position, 'insertion');
            break;
        }
      }
    }
  }
  if (parallel && basePoint && hoveredLine && isEntityVisible(hoveredLine, doc)) {
    const dir = sub(hoveredLine.p2, hoveredLine.p1);
    const length = Math.hypot(dir.x, dir.y);
    if (length > EPS) {
      const unit = scale(dir, 1 / length);
      const distance = dot(sub(cursorWorld, basePoint), unit);
      if (Math.abs(distance) > EPS) {
        const point = add(basePoint, scale(unit, distance));
        consider(point, 'parallel', [{ origin: basePoint, angleRad: angleBetweenPoints(basePoint, point), label: 'Parallel' }]);
      }
    }
  }
  if (extension) {
    const checkLineExt = (entity: LineEntity) => {
      const dir = sub(entity.p2, entity.p1);
      const length = Math.hypot(dir.x, dir.y);
      if (length <= EPS) return;
      const unit = scale(dir, 1 / length);
      const distance = dot(sub(cursorWorld, entity.p1), unit);
      if (distance >= -EPS && distance <= length + EPS) return;
      const point = add(entity.p1, scale(unit, distance));
      const origin = distance < 0 ? entity.p1 : entity.p2;
      consider(point, 'extension', [{ origin, angleRad: angleBetweenPoints(origin, point), label: 'Extension' }]);
    };
    if (sceneIdx) {
      const extRadius = Math.max(bestDistance * 25, 250 / cameraZoom);
      sceneIdx.topBvh.forEachIntersecting(
        cursorWorld.x - extRadius,
        cursorWorld.y - extRadius,
        cursorWorld.x + extRadius,
        cursorWorld.y + extRadius,
        (entIdx) => {
          const entity = doc.entities[entIdx];
          if (entity.type === 'line' && isEntityVisible(entity, doc)) checkLineExt(entity);
        },
      );
    } else {
      for (const entity of doc.entities) {
        if (entity.type !== 'line' || !isEntityVisible(entity, doc)) continue;
        checkLineExt(entity);
      }
    }
  }
  return best;
}

const ISOMETRIC_AXES = {
  left: [{ x: 0, y: 1 }, { x: -Math.sqrt(3) / 2, y: 0.5 }],
  top: [{ x: Math.sqrt(3) / 2, y: 0.5 }, { x: -Math.sqrt(3) / 2, y: 0.5 }],
  right: [{ x: Math.sqrt(3) / 2, y: 0.5 }, { x: 0, y: 1 }],
};

export function applyIsometricConstraint(base: Point2D, cursor: Point2D, isoplane: 'left' | 'top' | 'right'): Point2D {
  const [first, second] = ISOMETRIC_AXES[isoplane];
  const delta = sub(cursor, base);
  const firstDistance = dot(delta, first);
  const secondDistance = dot(delta, second);
  return Math.abs(firstDistance) >= Math.abs(secondDistance)
    ? add(base, scale(first, firstDistance))
    : add(base, scale(second, secondDistance));
}

type Segment = Extract<CurvePrimitive, { kind: 'segment' }>;

function pathSegments(points: readonly Point2D[], closed = false): Segment[] {
  return points.slice(0, closed ? points.length : Math.max(0, points.length - 1)).map((p1, i) => ({
    kind: 'segment', p1, p2: points[(i + 1) % points.length],
  }));
}

interface SelectionGeometry {
  curves: CurvePrimitive[];
  points: Point2D[];
  // Loops within each area use even-odd fill, so a fence in a hole misses.
  areas: Point2D[][][];
}

function selectionGeometry(entity: CadEntity, doc: CadDocument): SelectionGeometry {
  const curves: CurvePrimitive[] = [];
  const points: Point2D[] = [];
  const areas: Point2D[][][] = [];
  const addPath = (path: readonly Point2D[], closed = false) => {
    if (path.length === 1) points.push(path[0]);
    if (path.length > 1) curves.push(...pathSegments(path, closed));
  };
  const addArea = (loops: Point2D[][]) => {
    for (const loop of loops) addPath(loop, true);
    areas.push(loops.filter((loop) => loop.length >= 3));
  };

  switch (entity.type) {
    case 'point':
      points.push(entity.position);
      break;
    case 'polyline':
    case 'spline': {
      const vertices = entity.type === 'polyline' ? entity.vertices : entity.points;
      if (vertices.length === 1) points.push(vertices[0]);
      else curves.push(...entityToPrimitives(entity, doc));
      break;
    }
    case 'line':
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'ray':
    case 'xline':
      curves.push(...entityToPrimitives(entity, doc));
      break;
    case 'mline':
      curves.push(...entityToPrimitives(entity, doc));
      if (entity.points.length === 1) points.push(entity.points[0]);
      break;
    case 'arctext':
      curves.push({ ...entity, kind: 'arc' });
      break;
    case 'donut':
      curves.push({ kind: 'circle', center: entity.center, radius: entity.outerRadius });
      if (entity.innerRadius > 0) curves.push({ kind: 'circle', center: entity.center, radius: entity.innerRadius });
      break;
    case 'hatch':
    case 'gradient':
    case 'region':
      addArea(entity.loops);
      break;
    case 'wipeout':
      addArea([entity.points]);
      break;
    case 'leader':
      addPath(entity.points);
      for (const path of entity.extraLeaders ?? []) addPath(path);
      break;
    case 'dimension': {
      const { arc, dimLineStart, dimLineEnd, ext1Start, ext1End, ext2Start, ext2End, textPoint } = computeDimensionGeometry(entity, doc);
      if (arc) curves.push({ ...arc, kind: 'arc' });
      else addPath([dimLineStart, dimLineEnd]);
      if (ext1Start && ext1End) addPath([ext1Start, ext1End]);
      if (ext2Start && ext2End) addPath([ext2Start, ext2End]);
      points.push(textPoint);
      break;
    }
    case 'insert': {
      let children = resolveInsertEntities(entity, doc);
      const hasClip = Boolean(entity.clipPolygon && entity.clipPolygon.length >= 3);
      if (hasClip) {
        children = clipEntitiesToPolygon(children, entity.clipPolygon!, doc);
      }
      const visibleChildren = children.filter((child) => isEntityVisible(child, doc));
      if (children.length === 0 && !hasClip) points.push(entity.position);
      for (const child of visibleChildren) {
        const geometry = selectionGeometry(child, doc);
        curves.push(...geometry.curves);
        points.push(...geometry.points);
        areas.push(...geometry.areas);
      }
      break;
    }
    default: {
      const bounds = entityBBox(entity, doc);
      if (!isBBoxValid(bounds)) break;
      const { minX, minY, maxX, maxY } = bounds;
      addArea([[{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }]]);
    }
  }
  return { curves, points, areas };
}

function pointOnSegment(point: Point2D, edge: Segment): boolean {
  const direction = sub(edge.p2, edge.p1);
  const length = Math.hypot(direction.x, direction.y);
  if (length <= EPS) return dist(point, edge.p1) <= EPS;
  const unit = scale(direction, 1 / length);
  const offset = sub(point, edge.p1);
  const along = dot(offset, unit);
  return along >= -EPS && along <= length + EPS && Math.abs(unit.x * offset.y - unit.y * offset.x) <= EPS;
}

function curveEdgeIntersections(curve: CurvePrimitive, edge: Segment): Point2D[] {
  const hits = intersectPrimitives(curve, edge);
  if (curve.kind === 'segment') {
    // The shared intersection routine reports a unique intersection only.
    for (const point of [edge.p1, edge.p2]) if (pointOnSegment(point, curve)) hits.push(point);
    for (const point of [curve.p1, curve.p2]) if (pointOnSegment(point, edge)) hits.push(point);
  } else if (curve.kind === 'ray' || curve.kind === 'xline') {
    for (const point of [edge.p1, edge.p2]) {
      const projected = projectPointOnLine(point, curve.origin, add(curve.origin, curve.dir));
      if (dist(projected.point, point) <= EPS && (curve.kind === 'xline' || projected.t >= -EPS)) hits.push(point);
    }
  }
  return hits;
}

/** Parameterize finite curves so a concave window can test each interval between intersections. */
function parameterize(curve: Exclude<CurvePrimitive, { kind: 'ray' | 'xline' }>) {
  if (curve.kind === 'segment') {
    return {
      at: (t: number) => lerp(curve.p1, curve.p2, t),
      parameter: (p: Point2D) => projectPointOnLine(p, curve.p1, curve.p2).t,
    };
  }
  const start = curve.kind === 'arc' ? curve.startAngle : 0;
  const clockwise = curve.kind === 'arc' && curve.clockwise;
  const direction = clockwise ? -1 : 1;
  const sweep = curve.kind === 'arc'
    ? clockwise ? arcSweepCCW(curve.endAngle, start) : arcSweepCCW(start, curve.endAngle)
    : TWO_PI;
  return {
    at: (t: number) => polarPoint(curve.center, curve.radius, start + direction * sweep * t),
    parameter: (p: Point2D) => normalizeAngle(direction * (angleBetweenPoints(curve.center, p) - start)) / sweep,
  };
}

function curveInsidePolygon(curve: CurvePrimitive, edges: Segment[], inside: (p: Point2D) => boolean): boolean {
  if (curve.kind === 'ray' || curve.kind === 'xline') return false;
  const { at, parameter } = parameterize(curve);
  if (!inside(at(0)) || !inside(at(1))) return false;
  const cuts = [0, 1];
  for (const edge of edges) {
    for (const hit of curveEdgeIntersections(curve, edge)) {
      const t = parameter(hit);
      if (t > 0 && t < 1) cuts.push(t);
    }
  }
  cuts.sort((a, b) => a - b);
  return cuts.every((cut, i) => i === 0 || inside(at((cuts[i - 1] + cut) / 2)));
}

function withinEntityFill(point: Point2D, entity: CadEntity, areas: SelectionGeometry['areas']): boolean {
  if (entity.type === 'donut') {
    const radius = dist(point, entity.center);
    return radius >= entity.innerRadius && radius <= entity.outerRadius;
  }
  return areas.some((loops) => loops.filter((loop) => pointInPolygon(point, loop)).length % 2 === 1);
}

export function selectEntitiesByPolygon(doc: CadDocument, polygon: readonly Point2D[], crossing: boolean): Set<string> {
  const selected = new Set<string>();
  if (polygon.length < 3) return selected;
  const edges = pathSegments(polygon, true);
  const inside = (point: Point2D) => pointInPolygon(point, polygon) || edges.some((edge) => pointOnSegment(point, edge));
  for (const entity of doc.entities) {
    if (!isEntityVisible(entity, doc)) continue;
    const { curves, points, areas } = selectionGeometry(entity, doc);
    if (!curves.length && !points.length) continue;
    const matches = crossing
      ? points.some(inside) || curves.some((curve) => {
        if (edges.some((edge) => curveEdgeIntersections(curve, edge).length > 0)) return true;
        return curve.kind !== 'xline' && curve.kind !== 'ray' && inside(parameterize(curve).at(0));
      }) || polygon.some((point) => withinEntityFill(point, entity, areas))
      : points.every(inside) && curves.every((curve) => curveInsidePolygon(curve, edges, inside));
    if (matches) selected.add(entity.id);
  }
  return selected;
}

export function selectEntitiesByLasso(doc: CadDocument, lassoPolygon: readonly Point2D[], crossing: boolean): Set<string> {
  return selectEntitiesByPolygon(doc, lassoPolygon, crossing);
}

export function selectEntitiesByFence(doc: CadDocument, fencePoints: readonly Point2D[]): Set<string> {
  const selected = new Set<string>();
  if (fencePoints.length < 2) return selected;
  const edges = pathSegments(fencePoints);
  for (const entity of doc.entities) {
    if (!isEntityVisible(entity, doc)) continue;
    const { curves, points, areas } = selectionGeometry(entity, doc);
    if (points.some((point) => edges.some((edge) => pointOnSegment(point, edge)))
      || curves.some((curve) => edges.some((edge) => curveEdgeIntersections(curve, edge).length > 0))
      || fencePoints.some((point) => withinEntityFill(point, entity, areas))) selected.add(entity.id);
  }
  return selected;
}

export function selectSimilarEntities(
  doc: CadDocument,
  seedIds: ReadonlySet<string>,
  criteria: { matchLayer?: boolean; matchColor?: boolean; matchLinetype?: boolean } = { matchLayer: true },
): Set<string> {
  const signature = (entity: CadEntity) => JSON.stringify([
    entity.type,
    criteria.matchLayer ? entity.layer.toLowerCase() : null,
    criteria.matchColor ? entity.color.toLowerCase() : null,
    criteria.matchLinetype ? entity.linetype : null,
  ]);
  const signatures = new Set(doc.entities.filter((entity) => seedIds.has(entity.id)).map(signature));
  return new Set(doc.entities
    .filter((entity) => isEntityVisible(entity, doc) && signatures.has(signature(entity)))
    .map((entity) => entity.id));
}

export function getEntitiesAtPointOrdered(doc: CadDocument, worldPt: Point2D, tol: number): CadEntity[] {
  return doc.entities.filter((entity) => isEntityVisible(entity, doc))
    .map((entity) => {
      const distance = entityDistanceToPoint(entity, worldPt, doc);
      const branches = entity.type === 'leader' ? entity.extraLeaders ?? [] : [];
      const branchDistance = branches.reduce((nearest, branch) => pathSegments(branch).reduce(
        (best, edge) => Math.min(best, distPointToSegment(worldPt, edge.p1, edge.p2)), nearest,
      ), distance);
      return { entity, distance: branchDistance };
    })
    .filter(({ distance }) => Number.isFinite(distance) && distance <= tol)
    .sort((a, b) => a.distance - b.distance)
    .map(({ entity }) => entity);
}

function layerKey(name: string): string {
  return tableNameKey(name);
}

export function saveLayerState(doc: CadDocument, name: string): CadDocument {
  const label = name.trim();
  if (!label) return doc;
  const states = doc.layerStates ?? [];
  const existing = states.find((state) => layerKey(state.name) === layerKey(label));
  // Saving under an existing name in another spelling updates that state and keeps its name.
  const state = { id: existing?.id ?? createId('layerstate'), name: existing?.name ?? label, layers: doc.layers.map((layer) => ({ ...layer })), createdAt: new Date().toISOString() };
  return { ...doc, layerStates: existing ? states.map((item) => item === existing ? state : item) : [...states, state] };
}

/** The layer properties each bit of a DXF/DWG layer state mask restores. */
const LAYER_STATE_MASK_PROPS: ReadonlyArray<readonly [number, readonly (keyof Layer)[]]> = [
  [1, ['visible']], [2, ['frozen']], [4, ['locked']], [8, ['printable']], [32, ['color', 'colorAci', 'sourceTrueColor']],
  [64, ['linetype']], [128, ['lineweight', 'lineweightDefault']], [256, ['plotStyleName']], [1024, ['transparency']],
];

export function restoreLayerState(doc: CadDocument, stateIdOrName: string): CadDocument {
  const states = doc.layerStates ?? [];
  const state = states.find((item) => item.id === stateIdOrName)
    ?? states.find((item) => layerKey(item.name) === layerKey(stateIdOrName.trim()));
  if (!state) return doc;
  const savedLayers = new Map(state.layers.map((layer) => [layerKey(layer.name), layer]));
  const current = layerKey(doc.currentLayer);
  const layers = doc.layers.map((layer) => {
    const key = layerKey(layer.name);
    const saved = savedLayers.get(key);
    if (!saved) return layer;
    const { handle: _savedHandle, ...savedProps } = saved;
    // A layer state read from a DXF/DWG file may set only some properties (its mask). Desk2D's own set all.
    let props: Omit<Layer, 'handle'> = savedProps;
    if (state.mask !== undefined) {
      const { handle: _handle, ...own } = layer;
      const next: Record<string, unknown> = { ...own };
      for (const [bit, keys] of LAYER_STATE_MASK_PROPS) {
        if (!(state.mask & bit)) continue;
        for (const k of keys) {
          if (Object.prototype.hasOwnProperty.call(savedProps, k)) next[k] = savedProps[k as keyof typeof savedProps];
          else delete next[k];
        }
      }
      props = next as Omit<Layer, 'handle'>;
    }
    return {
      ...props,
      name: layer.name,
      ...(layer.handle ? { handle: layer.handle } : {}),
      frozen: key === current ? false : props.frozen,
    };
  });
  return { ...doc, layers };
}

/** History line when someone tries to freeze the current layer (gns-lag-blokke-01). Values: cmd, layer. */
export const FREEZE_CURRENT_REFUSED =
  '{cmd}: The current layer "{layer}" cannot be frozen: new objects on it would not be shown. Make another layer current first.';

/** History line when new objects land on a current layer that is off or frozen (gns-lag-blokke-01). Value: layer. */
export const DRAWN_ON_HIDDEN_LAYER =
  'The current layer "{layer}" is turned off or frozen: new objects on it are drawn but not shown. Turn it on or thaw it in the Layers panel.';

/**
 * The line to show when an edit adds model objects to a current layer that is off or frozen, once per `scope`
 * (the drawing tab) and layer until the layer is shown again. `warned` keeps that state between edits.
 */
export function hiddenCurrentLayerNote(prev: CadDocument, next: CadDocument, scope: string, warned: Set<string>): string | null {
  const name = next.currentLayer.toLowerCase();
  const key = scope + '\u0000' + name;
  const layer = next.layers.find((l) => l.name.toLowerCase() === name);
  if (!layer || (layer.visible !== false && !layer.frozen)) {
    warned.delete(key);
    return null;
  }
  if (warned.has(key) || next.entities === prev.entities || next.activeSpace !== 'model') return null;
  const before = new Set(prev.entities.map((e) => e.id));
  if (!next.entities.some((e) => !before.has(e.id) && (e.layer || '0').toLowerCase() === name)) return null;
  warned.add(key);
  return historyLine(DRAWN_ON_HIDDEN_LAYER, { layer: layer.name });
}

export function layerFreezeByEntity(doc: CadDocument, layerName: string): CadDocument {
  const key = layerKey(layerName);
  if (key === layerKey(doc.currentLayer)) return doc;
  if (!doc.layers.some((layer) => layerKey(layer.name) === key && !layer.frozen)) return doc;
  return { ...doc, layers: doc.layers.map((layer) => layerKey(layer.name) === key ? { ...layer, frozen: true } : layer) };
}

export function layerThawAll(doc: CadDocument): CadDocument {
  if (!doc.layers.some((layer) => layer.frozen)) return doc;
  return { ...doc, layers: doc.layers.map((layer) => layer.frozen ? { ...layer, frozen: false } : layer) };
}

export function layerMakeCurrent(doc: CadDocument, layerName: string): CadDocument {
  const target = doc.layers.find((layer) => layerKey(layer.name) === layerKey(layerName));
  if (!target || (doc.currentLayer === target.name && !target.frozen)) return doc;
  const layers = target.frozen ? doc.layers.map((layer) => layer === target ? { ...layer, frozen: false } : layer) : doc.layers;
  return { ...doc, currentLayer: target.name, layers };
}

/** History line when a host layer operation leaves a matching layer inside attached references untouched. */
export const XREF_LAYER_UNCHANGED_NOTE = '{cmd}: Layer "{layer}" inside attached references is left unchanged.';

/** True when any attached Xref in `doc` defines or uses a layer with the same name as `layerName`. */
export function xrefHasLayer(doc: CadDocument, layerName: string): boolean {
  const target = layerKey(layerName);
  if (!target) return false;
  const entitiesUseLayer = (entities: readonly CadEntity[], depth = 0): boolean => {
    if (depth > 16) return false;
    for (const e of entities) {
      if (layerKey(e.layer) === target) return true;
      if (e.type === 'xref') {
        if (e.layers?.some((l) => layerKey(l.name) === target)) return true;
        if (entitiesUseLayer(e.entities, depth + 1)) return true;
      }
    }
    return false;
  };
  const scanForXrefs = (entities: readonly CadEntity[] | undefined): boolean => {
    if (!entities) return false;
    for (const e of entities) {
      if (e.type !== 'xref') continue;
      if (e.layers?.some((l) => layerKey(l.name) === target)) return true;
      if (entitiesUseLayer(e.entities, 1)) return true;
    }
    return false;
  };
  if (scanForXrefs(doc.entities)) return true;
  for (const layout of doc.layouts) if (scanForXrefs(layout.paperEntities)) return true;
  for (const block of Object.values(doc.blocks)) if (scanForXrefs(block.entities)) return true;
  for (const trace of doc.traces ?? []) if (scanForXrefs(trace.entities)) return true;
  return false;
}

function removeLayer(doc: CadDocument, source: string, target?: string): CadDocument {
  const removedIds = new Set<string>();
  const rewriteHostProps = (entity: CadEntity): CadEntity => {
    if (entity.type === 'insert' && entity.attributeOverrides) {
      let changed = false;
      const nextOverrides: NonNullable<typeof entity.attributeOverrides> = {};
      for (const [tag, ov] of Object.entries(entity.attributeOverrides)) {
        if (ov && ov.layer && layerKey(ov.layer) === source) {
          nextOverrides[tag] = { ...ov, layer: target ?? '0' };
          changed = true;
        } else {
          nextOverrides[tag] = ov;
        }
      }
      return changed ? { ...entity, attributeOverrides: nextOverrides } : entity;
    }
    if (
      target !== undefined &&
      entity.type === 'table' &&
      entity.worksheetBinding?.filterLayer &&
      layerKey(entity.worksheetBinding.filterLayer) === source
    ) {
      return { ...entity, worksheetBinding: { ...entity.worksheetBinding, filterLayer: target } };
    }
    return entity;
  };
  // Never recurse into XrefEntity.entities: objects inside attached references belong to the reference, not the host.
  const rewriteEntities = (entities: CadEntity[]): CadEntity[] => entities.flatMap((entity): CadEntity[] => {
    if (layerKey(entity.layer) === source) {
      if (target === undefined) {
        removedIds.add(entity.id);
        return [];
      }
      return [rewriteHostProps({ ...entity, layer: target })];
    }
    return [rewriteHostProps(entity)];
  });
  const entities = rewriteEntities(doc.entities);
  const blocks = Object.fromEntries(
    Object.entries(doc.blocks).map(([name, block]) => {
      const nextBlockEntities = rewriteEntities(block.entities);
      const nextDynamicParams = remapDynamicVisibilityIndices(
        block.entities,
        nextBlockEntities,
        block.dynamicParams,
      );
      const nextAttDefs = block.attDefs?.map((att) =>
        att.layer && layerKey(att.layer) === source
          ? { ...att, layer: target ?? '0' }
          : att,
      );
      return [
        name,
        {
          ...block,
          entities: nextBlockEntities,
          ...(nextAttDefs !== undefined ? { attDefs: nextAttDefs } : {}),
          ...(nextDynamicParams !== undefined ? { dynamicParams: nextDynamicParams } : {}),
        },
      ];
    }),
  );
  const pruneViewportOverrides = (overrides: Record<string, import('./types').LayerSymbologyOverride> | undefined) => {
    if (!overrides) return overrides;
    let changed = false;
    const out: Record<string, import('./types').LayerSymbologyOverride> = {};
    for (const [k, v] of Object.entries(overrides)) {
      if (layerKey(k) === source) changed = true;
      else out[k] = v;
    }
    return changed ? out : overrides;
  };
  const layouts = doc.layouts.map((layout) => ({
    ...layout,
    paperEntities: layout.paperEntities && rewriteEntities(layout.paperEntities),
    viewports: layout.viewports?.map((viewport) => ({
      ...viewport,
      frozenLayers: viewport.frozenLayers.filter((name) => layerKey(name) !== source),
      ...(viewport.layerOverrides ? { layerOverrides: pruneViewportOverrides(viewport.layerOverrides) } : {}),
    })),
  }));
  const traces = doc.traces?.map((trace) => ({ ...trace, entities: rewriteEntities(trace.entities) }));
  const frozenLayers = freezeNonDefaultTableHandles(LAYER_HANDLE_PREFIX, doc.layers);
  const dimLayer = doc.settings?.dimLayer?.trim();
  const settings =
    doc.settings && target !== undefined && dimLayer && dimLayer !== '.' && layerKey(dimLayer) === source
      ? { ...doc.settings, dimLayer: target }
      : doc.settings;
  const next = {
    ...doc,
    layers: frozenLayers.filter((layer) => layerKey(layer.name) !== source),
    entities,
    blocks,
    layouts,
    settings,
    ...(traces !== undefined ? { traces } : {}),
    constraints: removedIds.size ? doc.constraints?.filter((constraint) => !constraint.entityIds.some((id) => removedIds.has(id))) : doc.constraints,
  };
  return layerKey(doc.currentLayer) === source ? layerMakeCurrent(next, target ?? '0') : next;
}

export function layerMerge(doc: CadDocument, sourceLayer: string, targetLayer: string): CadDocument {
  const source = layerKey(sourceLayer);
  const target = doc.layers.find((layer) => layerKey(layer.name) === layerKey(targetLayer));
  if (source === '0' || !target || layerKey(target.name) === source || !doc.layers.some((layer) => layerKey(layer.name) === source)) return doc;
  return removeLayer(doc, source, target.name);
}

export function layerDeleteForce(doc: CadDocument, layerName: string): CadDocument {
  const key = layerKey(layerName);
  if (key === '0' || !doc.layers.some((layer) => layerKey(layer.name) === key)) return doc;
  return removeLayer(doc, key);
}

export function filterLayersByQuery(
  layers: readonly Layer[],
  query: string,
  filter: 'all' | 'used' | 'visible' | 'locked' | 'frozen' = 'all',
  doc?: CadDocument,
): Layer[] {
  const search = query.trim().toLowerCase();
  const used = new Set<string>();
  if (filter === 'used' && doc) {
    const markEntity = (entity: CadEntity, depth = 0, insideOwnLayerXref = false): void => {
      if (depth > 12) return;
      if (!insideOwnLayerXref || isHostSharedLayer(entity.layer)) {
        used.add(layerKey(entity.layer));
      }
      if (!insideOwnLayerXref && entity.type === 'insert' && entity.attributeOverrides) {
        for (const ov of Object.values(entity.attributeOverrides)) {
          if (ov?.layer) used.add(layerKey(ov.layer));
        }
      } else if (entity.type === 'xref') {
        const own = insideOwnLayerXref || xrefHasOwnLayers(entity);
        for (const child of entity.entities) markEntity(child, depth + 1, own);
      }
    };
    for (const entity of doc.entities) markEntity(entity);
    for (const layout of doc.layouts) for (const entity of layout.paperEntities ?? []) markEntity(entity);
    for (const block of Object.values(doc.blocks)) {
      for (const att of block.attDefs ?? []) {
        if (att.layer) used.add(layerKey(att.layer));
      }
      for (const entity of block.entities) markEntity(entity);
    }
    for (const trace of doc.traces ?? []) {
      for (const entity of trace.entities) markEntity(entity);
    }
  }
  return layers.filter((layer) => {
    if (!layerKey(layer.name).includes(search) && !layer.description?.toLowerCase().includes(search)) return false;
    switch (filter) {
      case 'used': return used.has(layerKey(layer.name));
      case 'visible': return layer.visible && !layer.frozen;
      case 'locked': return layer.locked;
      case 'frozen': return layer.frozen;
      default: return true;
    }
  });
}
