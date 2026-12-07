import { dist, filterHatchLoopsByIslandMode, Point2D, pointInPolygon, polygonArea, polygonBooleanArea } from '@geom/index';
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

/**
 * Prefer the tighter of a traced area and a region around the point. Ties go to the traced area (it keeps
 * islands and associativity, e.g. a kept original outline under its own region); a region with a hole
 * has the smaller net area and wins over the plain outline around it.
 */
function withRegion(doc: CadDocument, pt: Point2D, traced: Point2D[][] | null): Point2D[][] | null {
  const region = regionAt(doc, pt);
  if (!region) return traced;
  if (!traced) return region.loops;
  const tracedNet = polygonBooleanArea(traced);
  const regionNet = polygonBooleanArea(region.loops);
  return tracedNet <= regionNet * (1 + 1e-6) + 1e-9 ? traced : region.loops;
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

interface FillComponent {
  outer: Point2D[];
  holes: Point2D[][];
  area: number;
  box: { x0: number; y0: number; x1: number; y1: number };
}

function loopBox(l: readonly Point2D[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of l) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

/** Same outline (within drawing tolerance): equal area and bounding box. */
function sameLoop(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  const aa = Math.abs(polygonArea(a));
  const ab = Math.abs(polygonArea(b));
  if (Math.abs(aa - ab) > Math.max(1e-6, aa * 0.01)) return false;
  const ba = loopBox(a);
  const bb = loopBox(b);
  const tol = Math.max(1e-6, Math.hypot(ba.x1 - ba.x0, ba.y1 - ba.y0) * 0.005);
  return Math.abs(ba.x0 - bb.x0) <= tol && Math.abs(ba.y0 - bb.y0) <= tol && Math.abs(ba.x1 - bb.x1) <= tol && Math.abs(ba.y1 - bb.y1) <= tol;
}

function loopInside(inner: readonly Point2D[], outer: readonly Point2D[]): boolean {
  return inner.every((p) => pointInPolygon(p, outer) || outer.some((q) => dist(p, q) < 1e-9));
}

/** Split one shape's loops into filled pieces (outer + its own holes), by nesting depth. */
function componentsOf(loops: readonly Point2D[][]): FillComponent[] {
  const items = loops
    .filter((l) => l.length >= 3)
    .map((l) => ({ l, area: Math.abs(polygonArea(l)) }))
    .filter((x) => x.area > 0)
    .sort((a, b) => b.area - a.area);
  const comps: FillComponent[] = [];
  const depthOf = (i: number) => items.slice(0, i).filter((o) => loopInside(items[i].l, o.l)).length;
  items.forEach((it, i) => {
    if (depthOf(i) % 2 === 0) {
      comps.push({ outer: it.l, holes: [], area: it.area, box: loopBox(it.l) });
    } else {
      // Hole of the smallest piece that contains it.
      let best: FillComponent | null = null;
      for (const c of comps) if (loopInside(it.l, c.outer) && (!best || c.area < best.area)) best = c;
      best?.holes.push(it.l);
    }
  });
  return comps;
}

/**
 * Group selected closed shapes into fill areas by containment: a shape inside another selected shape
 * becomes its hole (a tree circle inside the terrace), a shape inside a hole is filled again, and
 * shapes side by side are separate areas. A region with several pieces is split per piece; duplicate
 * outlines (a region and the kept original under it) count once, and a selected shape that is already a
 * hole of the region around it is not added twice. Existing hatches/gradients are ignored. The dialog's
 * live count and the commit both use this, so they always agree.
 */
export function groupSelectedFillAreas(ents: readonly CadEntity[]): Point2D[][][] {
  const comps: FillComponent[] = [];
  for (const e of ents) {
    if (e.type === 'hatch' || e.type === 'gradient') continue;
    const loops = entityFillLoops(e);
    if (!loops) continue;
    for (const c of componentsOf(loops)) {
      const dup = comps.findIndex((o) => sameLoop(o.outer, c.outer));
      if (dup < 0) comps.push(c);
      else if (c.holes.length > comps[dup].holes.length) comps[dup] = c; // keep the one that knows its holes
    }
  }
  // Nesting depth among pieces: even = filled area, odd = hole of the nearest even container.
  const depth = comps.map((c, i) => comps.filter((o, j) => j !== i && o.area > c.area && loopInside(c.outer, o.outer)).length);
  const areas = new Map<FillComponent, Point2D[][]>();
  comps.forEach((c, i) => {
    if (depth[i] % 2 === 0) areas.set(c, [c.outer, ...c.holes]);
  });
  comps.forEach((c, i) => {
    if (depth[i] % 2 === 0) return;
    let parent: FillComponent | null = null;
    comps.forEach((o, j) => {
      if (depth[j] % 2 === 0 && depth[j] === depth[i] - 1 && o.area > c.area && loopInside(c.outer, o.outer)) {
        if (!parent || o.area < parent.area) parent = o;
      }
    });
    if (!parent) return;
    const target = areas.get(parent)!;
    // Already a hole of that piece (e.g. the kept cutter circle of a SUBTRACT): nothing to add.
    if ((parent as FillComponent).holes.some((h) => sameLoop(h, c.outer))) return;
    target.push(c.outer);
  });
  return [...areas.values()];
}

/**
 * The area of a closed shape clicked on its edge, with the closed shapes inside it as holes (the same
 * islands a click inside would find).
 */
export function fillAreaOfShape(doc: CadDocument, shape: CadEntity): Point2D[][] | null {
  const own = entityFillLoops(shape);
  if (!own) return null;
  const outer = componentsOf(own)[0]?.outer;
  if (!outer) return null;
  const inner = doc.entities.filter((e) => {
    if (e.id === shape.id || e.type === 'insert' || e.type === 'hatch' || e.type === 'gradient') return false;
    if (!isEntityVisible(e, doc)) return false;
    const l = entityFillLoops(e);
    return Boolean(l && l[0] && Math.abs(polygonArea(l[0])) < Math.abs(polygonArea(outer)) && loopInside(l[0], outer));
  });
  return groupSelectedFillAreas([shape, ...inner]).find((a) => sameLoop(a[0], outer)) ?? null;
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
  /** Duration of the last detection (ms): fast drawings are never throttled. */
  cost: number;
}
const hoverCache: HoverCache = { doc: null, loops: null, at: -Infinity, cost: 0 };
/** Above this many entities the hover outline is skipped (a click still detects the area). */
export const FILL_HOVER_MAX_ENTITIES = 4000;
const HOVER_THROTTLE_MS = 90;
const HOVER_SLOW_MS = 6;

/**
 * Loops of the area under the cursor for the live hover outline, or null — the same area a click fills
 * (same island mode, regions, SuperHatch items ignored). Detection runs on every move while it is cheap;
 * when it gets slow (big drawings) the last result is reused for at most 90 ms, and above 4000 entities
 * the outline is skipped.
 */
export function hoverFillArea(doc: CadDocument, cursor: Point2D): Point2D[][] | null {
  if (doc.entities.length > FILL_HOVER_MAX_ENTITIES) return null;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (hoverCache.doc === doc && hoverCache.cost > HOVER_SLOW_MS && now - hoverCache.at < HOVER_THROTTLE_MS) {
    return hoverCache.loops && pointInLoops(cursor, hoverCache.loops) ? hoverCache.loops : null;
  }
  const view = boundaryView(doc);
  const traced = detectEnclosedLoops(view, cursor);
  const filtered = traced && traced.length > 0 ? filterHatchLoopsByIslandMode(traced, doc.settings.hatchIslandMode ?? 'normal') : null;
  const loops = withRegion(view, cursor, filtered);
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  hoverCache.doc = doc;
  hoverCache.loops = loops && loops.length > 0 ? loops : null;
  hoverCache.at = end;
  hoverCache.cost = end - now;
  return hoverCache.loops;
}

/** Test helper: forget the cached hover area. */
export function resetFillAreaHoverCache(): void {
  hoverCache.doc = null;
  hoverCache.loops = null;
  hoverCache.at = -Infinity;
  hoverCache.cost = 0;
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
