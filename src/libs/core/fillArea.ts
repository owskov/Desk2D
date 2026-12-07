import { dist, Point2D, pointInPolygon, polygonArea } from '@geom/index';
import type { CadDocument, CadEntity, Layer } from './types';
import { detectEnclosedLoops, extractClosedLoop } from './entityOps';
import { isEntityVisible } from './colors';
import { detectEnclosedLoopsWithGapTol } from './v4ModifyOps';

/**
 * Shared click-inside area detection for HATCH, GRADIENT and SUPERHATCH.
 *
 * All three fill commands use the same boundary + island (hole) detection and the same
 * associativity matching, so a click inside a terrace with a tree circle always yields the
 * same outer loop + island loops, whatever is being filled.
 */
export interface FillAreaResult {
  /** Outer loop followed by island (hole) loops — even-odd fill. */
  loops: Point2D[][];
  /** Closed source entity per loop (null when the loop was traced from loose segments). */
  associativeIds: (string | null)[];
  usedGapBridge: boolean;
}

export interface FillAreaMiss {
  loops: null;
  leakPoints: Point2D[];
}

/** Even-odd point-in-region test over outer + hole loops. */
export function pointInLoops(p: Point2D, loops: readonly (readonly Point2D[])[]): boolean {
  let inside = false;
  for (const loop of loops) {
    if (loop.length >= 3 && pointInPolygon(p, loop)) inside = !inside;
  }
  return inside;
}

/** Match each detected loop back to the closed source entity it came from (associativity). */
export function matchLoopsToSources(doc: CadDocument, loops: readonly Point2D[][]): (string | null)[] {
  const closedSources: { id: string; loop: Point2D[] }[] = [];
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc) || e.type === 'hatch' || e.type === 'gradient') continue;
    const loop = extractClosedLoop(e);
    if (loop && loop.length >= 3) closedSources.push({ id: e.id, loop });
  }
  return loops.map((l) => {
    const lArea = Math.abs(polygonArea(l));
    const match = closedSources.find((src) => {
      const sArea = Math.abs(polygonArea(src.loop));
      if (Math.abs(sArea - lArea) > Math.max(1e-2, lArea * 0.02)) return false;
      // All source vertices must lie on this loop (never confuse an outer boundary with an island).
      return src.loop.every((p) => l.some((q) => dist(p, q) < 0.25));
    });
    return match ? match.id : null;
  });
}

/** True for the inserts of a SuperHatch fill (they are items, not boundaries). */
function isSuperHatchItem(e: CadEntity, doc: CadDocument): boolean {
  if (e.type !== 'insert' || !e.groupId) return false;
  const g = doc.groups?.[e.groupId];
  return Boolean(g && typeof g.name === 'string' && g.name.startsWith('SUPERHATCH_'));
}

const boundaryViewCache = new WeakMap<CadDocument, CadDocument>();
/**
 * The drawing as seen by boundary detection: SuperHatch items are left out, so hundreds of tiles never
 * act as boundaries (or slow the trace down). Cached per document version.
 */
function boundaryView(doc: CadDocument): CadDocument {
  const hit = boundaryViewCache.get(doc);
  if (hit) return hit;
  let view = doc;
  if (doc.groups && doc.entities.some((e) => isSuperHatchItem(e, doc))) {
    view = { ...doc, entities: doc.entities.filter((e) => !isSuperHatchItem(e, doc)) };
  }
  boundaryViewCache.set(doc, view);
  return view;
}

/** Smallest visible region containing `pt` (regions are filled areas, not traced edges). */
function regionAt(doc: CadDocument, pt: Point2D): { id: string; loops: Point2D[][]; area: number } | null {
  let best: { id: string; loops: Point2D[][]; area: number } | null = null;
  for (const e of doc.entities) {
    if (e.type !== 'region' || e.loops.length === 0 || !isEntityVisible(e, doc)) continue;
    if (!pointInLoops(pt, e.loops)) continue;
    const area = Math.max(...e.loops.map((l) => Math.abs(polygonArea(l))));
    if (!best || area < best.area) best = { id: e.id, loops: e.loops, area };
  }
  return best;
}

function outerArea(loops: readonly Point2D[][]): number {
  let m = 0;
  for (const l of loops) m = Math.max(m, Math.abs(polygonArea(l)));
  return m;
}

/** Prefer the tighter of a traced area and a region around the point. */
function withRegion(doc: CadDocument, pt: Point2D, traced: Point2D[][] | null): Point2D[][] | null {
  const region = regionAt(doc, pt);
  if (!region) return traced;
  if (traced && outerArea(traced) < region.area - 1e-9) return traced;
  return region.loops;
}

/**
 * Detect the closed area around `pt` using the drawing's HATCH gap tolerance and island mode.
 * Regions (with their holes) count as areas; SuperHatch items never count as boundaries.
 */
export function detectFillArea(doc: CadDocument, pt: Point2D): FillAreaResult | FillAreaMiss {
  const view = boundaryView(doc);
  const detected = detectEnclosedLoopsWithGapTol(
    view,
    pt,
    doc.settings.hatchGapTolerance ?? 0,
    doc.settings.hatchIslandMode ?? 'normal',
  );
  const loops = withRegion(view, pt, detected.loops);
  if (!loops) return { loops: null, leakPoints: detected.leakPoints };
  return {
    loops,
    associativeIds: loops === detected.loops ? matchLoopsToSources(view, loops) : loops.map(() => null),
    usedGapBridge: loops === detected.loops && detected.usedGapBridge,
  };
}

/**
 * Closed loops of a selected entity (closed polyline, circle, ellipse, region, hatch, gradient, …),
 * keeping region holes. Returns null for open geometry.
 */
export function entityFillLoops(ent: CadEntity): Point2D[][] | null {
  if (ent.type === 'region' || ent.type === 'hatch' || ent.type === 'gradient') {
    return ent.loops.length > 0 ? ent.loops : null;
  }
  const loop = extractClosedLoop(ent);
  return loop && loop.length >= 3 ? [loop] : null;
}

/**
 * Group selected closed shapes into fill areas by containment: a shape inside another selected shape
 * becomes its hole (a tree circle inside the terrace), a shape inside a hole is filled again, and
 * shapes side by side are separate areas. Existing hatches/gradients are ignored (they only repeat
 * the outline they fill). The dialog's live count and the commit both use this, so they always agree.
 */
export function groupSelectedFillAreas(ents: readonly CadEntity[]): Point2D[][][] {
  const units: { loops: Point2D[][]; outer: Point2D[]; area: number }[] = [];
  for (const e of ents) {
    if (e.type === 'hatch' || e.type === 'gradient') continue;
    const loops = entityFillLoops(e);
    if (!loops) continue;
    let outer = loops[0];
    let area = Math.abs(polygonArea(outer));
    for (const l of loops) {
      const a = Math.abs(polygonArea(l));
      if (a > area) { area = a; outer = l; }
    }
    if (area > 0) units.push({ loops, outer, area });
  }
  const parent = units.map(() => -1);
  const depth = units.map(() => 0);
  units.forEach((u, i) => {
    let best = -1;
    units.forEach((o, j) => {
      if (j === i || o.area <= u.area) return;
      if (u.outer.every((p) => pointInPolygon(p, o.outer) || o.outer.some((q) => dist(p, q) < 1e-9))) {
        depth[i]++;
        if (best < 0 || o.area < units[best].area) best = j;
      }
    });
    parent[i] = best;
  });
  const areas: Point2D[][][] = [];
  units.forEach((u, i) => {
    if (depth[i] % 2 !== 0) return;
    const loops = [...u.loops];
    units.forEach((c, k) => {
      if (parent[k] === i && depth[k] % 2 === 1) loops.push(...c.loops);
    });
    areas.push(loops);
  });
  return areas;
}

// ---------------------------------------------------------------------------
// Hover preview cache: the outline of the area a click would fill.
// Re-detecting on every mouse move is expensive on large drawings, so the last hit is
// reused while the cursor stays inside it, and misses are throttled.
// ---------------------------------------------------------------------------

interface HoverCache {
  doc: CadDocument | null;
  loops: Point2D[][] | null;
  at: number;
}
const hoverCache: HoverCache = { doc: null, loops: null, at: -Infinity };
/** Above this many entities the hover outline is skipped (a click still detects the area). */
export const FILL_HOVER_MAX_ENTITIES = 4000;
const HOVER_THROTTLE_MS = 90;

/**
 * Loops of the area under the cursor for the live hover outline, or null.
 * Cheap by design: the last hit is reused while the cursor stays inside it; otherwise detection runs at
 * most every 90 ms, uses the plain trace (no gap bridging / leak search) and is skipped on very large
 * drawings.
 */
export function hoverFillArea(doc: CadDocument, cursor: Point2D): Point2D[][] | null {
  if (doc.entities.length > FILL_HOVER_MAX_ENTITIES) return null;
  const sameDoc = hoverCache.doc === doc;
  if (sameDoc && hoverCache.loops && pointInLoops(cursor, hoverCache.loops)) return hoverCache.loops;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (sameDoc && now - hoverCache.at < HOVER_THROTTLE_MS) return null;
  const view = boundaryView(doc);
  const loops = withRegion(view, cursor, detectEnclosedLoops(view, cursor));
  hoverCache.doc = doc;
  hoverCache.loops = loops && loops.length > 0 ? loops : null;
  hoverCache.at = now;
  return hoverCache.loops;
}

/** Test helper: forget the cached hover area. */
export function resetFillAreaHoverCache(): void {
  hoverCache.doc = null;
  hoverCache.loops = null;
  hoverCache.at = -Infinity;
}

/** Layer for new fills: the current layer, but never layer 0 (fills then go to "HATCH"). */
export function fillTargetLayer(doc: CadDocument): { layer: string; createLayer: boolean } {
  const cur = doc.currentLayer || '0';
  if (cur !== '0') return { layer: cur, createLayer: false };
  const existing = doc.layers.find((l) => l.name.toUpperCase() === 'HATCH');
  return existing ? { layer: existing.name, createLayer: false } : { layer: 'HATCH', createLayer: true };
}

/** Add `name` as a new layer cloned from layer 0 when it does not exist yet. */
export function ensureLayer(doc: CadDocument, name: string, color = '#22c55e'): CadDocument {
  if (doc.layers.some((l) => l.name.toUpperCase() === name.toUpperCase())) return doc;
  const base = doc.layers.find((l) => l.name === '0') ?? doc.layers[0];
  const layer: Layer = base
    ? { ...base, name, color, locked: false, frozen: false, visible: true, handle: undefined, description: undefined }
    : { name, color, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true };
  return { ...doc, layers: [...doc.layers, layer] };
}
