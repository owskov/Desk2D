import { dist, Point2D, pointInPolygon, polygonArea } from '@geom/index';
import type { CadDocument, CadEntity, Layer } from './types';
import { extractClosedLoop } from './entityOps';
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

/** Detect the closed area around `pt` using the drawing's HATCH gap tolerance and island mode. */
export function detectFillArea(doc: CadDocument, pt: Point2D): FillAreaResult | FillAreaMiss {
  const detected = detectEnclosedLoopsWithGapTol(
    doc,
    pt,
    doc.settings.hatchGapTolerance ?? 0,
    doc.settings.hatchIslandMode ?? 'normal',
  );
  if (!detected.loops) return { loops: null, leakPoints: detected.leakPoints };
  return {
    loops: detected.loops,
    associativeIds: matchLoopsToSources(doc, detected.loops),
    usedGapBridge: detected.usedGapBridge,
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

// ---------------------------------------------------------------------------
// Hover preview cache: the outline of the area a click would fill.
// Re-detecting on every mouse move is expensive on large drawings, so the last hit is
// reused while the cursor stays inside it, and misses are throttled.
// ---------------------------------------------------------------------------

interface HoverCache {
  doc: CadDocument | null;
  loops: Point2D[][] | null;
  missAt: number;
  missPt: Point2D | null;
}
const hoverCache: HoverCache = { doc: null, loops: null, missAt: 0, missPt: null };

/** Loops of the area under the cursor for live hover preview (cached; null when nothing closed). */
export function hoverFillArea(doc: CadDocument, cursor: Point2D, minMoveForRetry = 0): Point2D[][] | null {
  if (hoverCache.doc === doc && hoverCache.loops && pointInLoops(cursor, hoverCache.loops)) {
    return hoverCache.loops;
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (
    hoverCache.doc === doc &&
    !hoverCache.loops &&
    hoverCache.missPt &&
    now - hoverCache.missAt < 120 &&
    dist(hoverCache.missPt, cursor) <= minMoveForRetry
  ) {
    return null;
  }
  const res = detectFillArea(doc, cursor);
  hoverCache.doc = doc;
  if (res.loops) {
    hoverCache.loops = res.loops;
    hoverCache.missPt = null;
    return res.loops;
  }
  hoverCache.loops = null;
  hoverCache.missAt = now;
  hoverCache.missPt = cursor;
  return null;
}

/** Test helper: forget the cached hover area. */
export function resetFillAreaHoverCache(): void {
  hoverCache.doc = null;
  hoverCache.loops = null;
  hoverCache.missAt = 0;
  hoverCache.missPt = null;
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
