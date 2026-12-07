import { booleanLoops2D, dist, filterHatchLoopsByIslandMode, Point2D, pointInPolygon, polygonArea, polygonBooleanArea } from '@geom/index';
import type { CadDocument, CadEntity, Layer } from './types';
import { detectEnclosedLoops, entityBBox, extractClosedLoop } from './entityOps';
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
    // Only the piece under the point (a UNION of separate shapes is one region with several pieces).
    const comp = regionComponentAt(e.loops, pt);
    if (!comp) continue;
    if (!best || comp.area < best.area) best = { id: e.id, loops: [comp.outer, ...comp.holes], area: comp.area };
  }
  return best;
}

const componentCache = new WeakMap<readonly Point2D[][], FillComponent[]>();
function cachedComponents(loops: Point2D[][]): FillComponent[] {
  let c = componentCache.get(loops);
  if (!c) {
    c = componentsOf(loops);
    componentCache.set(loops, c);
  }
  return c;
}

/** The piece (outer + its holes) of a multi-loop shape that contains `pt`, else the one nearest to it. */
function regionComponentAt(loops: Point2D[][], pt: Point2D): FillComponent | null {
  const comps = cachedComponents(loops);
  let inside: FillComponent | null = null;
  for (const c of comps) {
    if (pointInLoops(pt, [c.outer, ...c.holes]) && (!inside || c.area < inside.area)) inside = c;
  }
  if (inside) return inside;
  let nearest: FillComponent | null = null;
  let nd = Infinity;
  for (const c of comps) {
    const d = distToLoop(pt, c.outer);
    if (d < nd) {
      nd = d;
      nearest = c;
    }
  }
  return nearest;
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
  const picked = withRegion(view, pt, detected.loops);
  if (!picked) return { loops: null, leakPoints: detected.leakPoints };
  const loops = normalizeFillLoops(picked);
  const traced = picked === detected.loops;
  return {
    loops,
    associativeIds: traced ? matchLoopsToSources(view, loops) : loops.map(() => null),
    usedGapBridge: traced && detected.usedGapBridge,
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
  if (!(Math.abs(ba.x0 - bb.x0) <= tol && Math.abs(ba.y0 - bb.y0) <= tol && Math.abs(ba.x1 - bb.x1) <= tol && Math.abs(ba.y1 - bb.y1) <= tol)) {
    return false;
  }
  // Equal area + box is not enough (two mirrored triangles share both): every vertex of each outline
  // must lie on the other one.
  return verticesOnLoop(a, b, tol) && verticesOnLoop(b, a, tol);
}

function distToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToLoop(p: Point2D, loop: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const d = distToSegment(p, loop[i], loop[(i + 1) % loop.length]);
    if (d < best) best = d;
  }
  return best;
}

function verticesOnLoop(a: readonly Point2D[], b: readonly Point2D[], tol: number): boolean {
  for (const p of a) if (distToLoop(p, b) > tol) return false;
  return true;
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
  return [...areas.values()].map(normalizeFillLoops);
}

/**
 * The area of a closed shape clicked on its edge, with the closed shapes inside it as holes (the same
 * islands a click inside would find). `near` (the click) picks the piece of a multi-piece region.
 */
export function fillAreaOfShape(doc: CadDocument, shape: CadEntity, near?: Point2D): Point2D[][] | null {
  const own = entityFillLoops(shape);
  if (!own) return null;
  // The piece that was clicked (nearest edge), not simply the largest piece of a multi-piece region.
  const piece = near ? regionComponentAt(own, near) : componentsOf(own)[0];
  const outer = piece?.outer;
  if (!outer) return null;
  // Island mode "Ignore": other shapes inside are filled over, but a region's own holes stay (they are
  // part of the shape, not islands) — same as a click inside.
  if ((doc.settings.hatchIslandMode ?? 'normal') === 'ignore') return [outer, ...piece.holes];
  const inner = doc.entities.filter((e) => {
    if (e.id === shape.id || e.type === 'insert' || e.type === 'hatch' || e.type === 'gradient') return false;
    if (!isEntityVisible(e, doc)) return false;
    const l = entityFillLoops(e);
    return Boolean(l && l[0] && Math.abs(polygonArea(l[0])) < Math.abs(polygonArea(outer)) && loopInside(l[0], outer));
  });
  // The clicked area plus everything nested in it (islands inside holes are filled again), exactly as a
  // click inside would fill it.
  const all = groupSelectedFillAreas([shape, ...inner]);
  const own2 = all.find((a) => sameLoop(a[0], outer));
  if (!own2) return null;
  const nested = all.filter((a) => a !== own2 && loopInside(a[0], outer));
  return nested.length ? normalizeFillLoops([...own2, ...nested.flat()]) : own2;
}

/** How many of the selected shapes became holes of the fill areas (for the dialog's note). */
export function countSelectedHoles(ents: readonly CadEntity[], areas: readonly Point2D[][][]): number {
  let n = 0;
  for (const e of ents) {
    const loops = entityFillLoops(e);
    if (!loops) continue;
    // Any piece of the shape (a multi-piece region can have one piece inside another selected shape).
    if (componentsOf(loops).some((c) => areas.some((a) => a.slice(1).some((h) => sameLoop(h, c.outer))))) n++;
  }
  return n;
}

/**
 * Clean up the loops of ONE fill area before filling: identical outlines count once (two copies of a
 * cutout would otherwise cancel each other in even-odd filling) and cutouts that overlap each other are
 * merged into one hole (otherwise their overlap would be filled again). Nested islands stay as they are.
 * Returns the same array when nothing needed changing (callers cache by identity).
 */
export function normalizeFillLoops(loops: Point2D[][]): Point2D[][] {
  if (loops.length < 3) return loops;
  const kept: Point2D[][] = [];
  for (const l of loops) if (!kept.some((k) => sameLoop(k, l))) kept.push(l);
  const depth = kept.map((l, i) => kept.filter((o, j) => j !== i && Math.abs(polygonArea(o)) > Math.abs(polygonArea(l)) && loopInside(l, o)).length);
  const boxes = kept.map(loopBox);
  const parent = kept.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  let merged = false;
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      if (depth[i] !== depth[j] || depth[i] === 0) continue;
      const a = boxes[i];
      const b = boxes[j];
      if (a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0) continue;
      const overlap = polygonBooleanArea(booleanLoops2D([kept[i]], [kept[j]], 'intersect'));
      if (overlap > 1e-9 * Math.max(1, Math.abs(polygonArea(kept[i])))) {
        parent[find(j)] = find(i);
        merged = true;
      }
    }
  }
  if (!merged) return kept.length === loops.length ? loops : kept;
  const groups = new Map<number, Point2D[][]>();
  kept.forEach((l, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), l]);
  });
  const out: Point2D[][] = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      out.push(g[0]);
      continue;
    }
    let acc: Point2D[][] = [g[0]];
    for (let k = 1; k < g.length; k++) acc = booleanLoops2D(acc, [g[k]], 'union');
    out.push(...acc);
  }
  // Keep the outer outline first.
  out.sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
  return out;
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
  /** Entity list on which one detection exceeded HOVER_GIVE_UP_MS (hover off until it changes). */
  slowEntities: readonly CadEntity[] | null;
  /** Entity list whose last detection was slow (the second slow one in a row switches hover off). */
  slowOnce: readonly CadEntity[] | null;
}
const hoverCache: HoverCache = { doc: null, loops: null, at: -Infinity, cost: 0, slowEntities: null, slowOnce: null };
/** Above this many entities the hover outline is skipped (a click still detects the area). */
export const FILL_HOVER_MAX_ENTITIES = 4000;
const HOVER_THROTTLE_MS = 90;
const HOVER_SLOW_MS = 6;
const HOVER_GIVE_UP_MS = 100;
/** Above this many overlapping boundary pairs the hover outline is skipped before tracing (dense grids). */
export const HOVER_MAX_CROSSINGS = 12000; // ≈ 60 ms of tracing (measured ~5 ms per 1000 pairs)

/**
 * Loops of the area under the cursor for the live hover outline, or null — the same area a click fills
 * (same island mode, regions, SuperHatch items ignored). Detection runs on every move while it is cheap;
 * when it gets slow (big drawings) the last result is reused for at most 90 ms, and above 4000 entities
 * the outline is skipped.
 */
export function hoverFillArea(doc: CadDocument, cursor: Point2D): Point2D[][] | null {
  if (doc.entities.length > FILL_HOVER_MAX_ENTITIES) return null;
  // One detection took too long on this geometry (dense crossing lines): hover is switched off until the
  // drawing changes, so the mouse never freezes; a click still detects the area.
  if (hoverCache.slowEntities === doc.entities) return null;
  // Dense crossing geometry: skip before tracing (cheap sweep, cached per drawing version).
  if (boundaryCrossingEstimate(boundaryView(doc)) > HOVER_MAX_CROSSINGS) return null;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (hoverCache.doc === doc && hoverCache.cost > HOVER_SLOW_MS && now - hoverCache.at < HOVER_THROTTLE_MS) {
    return hoverCache.loops && pointInLoops(cursor, hoverCache.loops) ? hoverCache.loops : null;
  }
  const view = boundaryView(doc);
  const islandMode = doc.settings.hatchIslandMode ?? 'normal';
  const gapTol = doc.settings.hatchGapTolerance ?? 0;
  let filtered: Point2D[][] | null;
  if (gapTol > 0) {
    // Same gap bridging as the click (it traces normally first and only bridges on a miss).
    filtered = detectEnclosedLoopsWithGapTol(view, cursor, gapTol, islandMode).loops;
  } else {
    const traced = detectEnclosedLoops(view, cursor);
    filtered = traced && traced.length > 0 ? filterHatchLoopsByIslandMode(traced, islandMode) : null;
  }
  const picked = withRegion(view, cursor, filtered);
  let loops = picked ? normalizeFillLoops(picked) : null;
  // Same area as last time → same array, so per-area caches (SuperHatch layout, outline) keep hitting
  // while the cursor moves inside it, also across edits that do not touch it.
  if (loops && hoverCache.loops && sameLoops(loops, hoverCache.loops)) loops = hoverCache.loops;
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  hoverCache.doc = doc;
  hoverCache.loops = loops && loops.length > 0 ? loops : null;
  hoverCache.at = end;
  hoverCache.cost = end - now;
  // Two slow detections in a row on the same geometry (one GC pause or a cold first call is not enough).
  if (hoverCache.cost > HOVER_GIVE_UP_MS) {
    if (hoverCache.slowOnce === doc.entities) {
      hoverCache.slowEntities = doc.entities;
      hoverCache.loops = null;
    } else {
      hoverCache.slowOnce = doc.entities;
    }
  } else {
    hoverCache.slowOnce = null;
  }
  return hoverCache.loops;
}

function sameLoops(a: readonly Point2D[][], b: readonly Point2D[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const la = a[i];
    const lb = b[i];
    if (la.length !== lb.length) return false;
    for (let j = 0; j < la.length; j++) if (la[j].x !== lb[j].x || la[j].y !== lb[j].y) return false;
  }
  return true;
}

const crossingCache = new WeakMap<readonly CadEntity[], number>();
/**
 * Rough cost of tracing: how many pairs of boundary candidates have overlapping bounding boxes (each pair
 * is a possible intersection the trace must resolve). Counting stops at `limit`; cached per entity list.
 */
export function boundaryCrossingEstimate(doc: CadDocument, limit = HOVER_MAX_CROSSINGS + 1): number {
  const hit = crossingCache.get(doc.entities);
  if (hit !== undefined) return hit;
  const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const e of doc.entities) {
    if (e.type === 'text' || e.type === 'mtext' || e.type === 'hatch' || e.type === 'gradient' || e.type === 'insert') continue;
    if (!isEntityVisible(e, doc)) continue;
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX)) continue;
    boxes.push({ x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY });
  }
  boxes.sort((a, b) => a.x0 - b.x0);
  let pairs = 0;
  const active: typeof boxes = [];
  outer: for (const b of boxes) {
    let w = 0;
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      if (a.x1 < b.x0) continue; // left behind the sweep line
      active[w++] = a;
      if (a.y0 <= b.y1 && b.y0 <= a.y1 && ++pairs >= limit) break outer;
    }
    active.length = w;
    active.push(b);
  }
  crossingCache.set(doc.entities, pairs);
  return pairs;
}

/** Test helper: forget the cached hover area. */
export function resetFillAreaHoverCache(): void {
  hoverCache.doc = null;
  hoverCache.loops = null;
  hoverCache.at = -Infinity;
  hoverCache.cost = 0;
  hoverCache.slowEntities = null;
  hoverCache.slowOnce = null;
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
