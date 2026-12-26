/**
 * Change clouds of DWG Compare (sammenlign-panel-01): which parts of a change a cloud wraps, how near changes share a
 * cloud while changes far apart get one each, and saving the clouds in the drawing as real revision clouds (the same
 * closed bulged polyline REVCLOUD draws) on their own layer, which no cutting file ever takes.
 */
import { generateRevCloudVertices, type Point2D, type PolylineVertex } from '@geom/index';
import type { CadDocument, CadEntity, PolylineEntity } from './types';
import { effectiveTextHeight, entityBBox, makeBaseProps } from './entityOps';
import { dimensionLabelBox } from './partLayout';
import { ensureLayer } from './fillArea';

export interface ChangeBox { minX: number; minY: number; maxX: number; maxY: number }

/** The layer saved change clouds go on. Reference only: never cut (see `isRevisionCloudLayer`). */
export const REVISION_CLOUD_LAYER = 'REVISION_CLOUDS';

/** Whether a layer holds saved revision clouds: never part of a cutting file (nesting, CAM, laser, cut SVG). */
export function isRevisionCloudLayer(name: string | undefined): boolean {
  return typeof name === 'string' && name.toUpperCase() === REVISION_CLOUD_LAYER;
}

/** A cloud's arcs stand out by about this share of their chord (bulge 0.52 → sagitta 0.26 × chord). */
const BUMP = 0.27;
/** Clear space around a text inside its cloud, in text heights. */
const TEXT_MARGIN = 0.5;

const finite = (b: ChangeBox) => [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.minX <= b.maxX && b.minY <= b.maxY;
const grow = (b: ChangeBox, d: number): ChangeBox => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
const pointBox = (a: Point2D, b: Point2D = a): ChangeBox => ({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
const union = (a: ChangeBox, b: ChangeBox): ChangeBox => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
const samePoint = (a: Point2D | undefined, b: Point2D | undefined) => !a || !b ? a === b : Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9;

/** The part of one object a cloud wraps: its shown box, a text with clear space round its letters, a dimension with its value. */
export function objectCloudParts(e: CadEntity, doc: CadDocument, shown: ChangeBox): ChangeBox[] {
  if (e.type === 'text' || e.type === 'mtext') {
    const h = effectiveTextHeight(doc, e, false);
    return [grow(shown, (Number.isFinite(h) && h > 0 ? h : 0) * TEXT_MARGIN)];
  }
  if (e.type === 'dimension') {
    const label = dimensionLabel(e, doc);
    return label ? [union(shown, label)] : [shown];
  }
  return [shown];
}

function dimensionLabel(e: CadEntity, doc: CadDocument): ChangeBox | null {
  if (e.type !== 'dimension') return null;
  try {
    const b = dimensionLabelBox(doc, e);
    return finite(b) ? grow(b, (b.maxY - b.minY) * 0.15) : null;
  } catch {
    return null;
  }
}

/**
 * The parts a cloud wraps for one change in place: a line that got longer or shorter only where it grew or shrank,
 * a dimension around its old and new value and the points that moved, anything else around the whole object.
 */
export function changedPairCloudParts(
  kind: string, from: CadEntity, to: CadEntity, docA: CadDocument, docB: CadDocument, shownA: ChangeBox, shownB: ChangeBox,
): ChangeBox[] {
  if (kind === 'length' && from.type === 'line' && to.type === 'line') {
    if (samePoint(from.p1, to.p1)) return [pointBox(from.p2, to.p2)];
    if (samePoint(from.p2, to.p2)) return [pointBox(from.p1, to.p1)];
  }
  if (kind === 'dimension' && from.type === 'dimension' && to.type === 'dimension') {
    const parts: ChangeBox[] = [];
    const la = dimensionLabel(from, docA), lb = dimensionLabel(to, docB);
    if (la) parts.push(la);
    if (lb) parts.push(lb);
    for (const k of ['p1', 'p2', 'p3'] as const) {
      const a = from[k], b = to[k];
      if (a && b && !samePoint(a, b)) parts.push(pointBox(a, b));
    }
    if (parts.length > 0) return parts;
  }
  return [...objectCloudParts(from, docA, shownA), ...objectCloudParts(to, docB, shownB)];
}

/**
 * Revision clouds around the parts of the changes. Each part gets clear space in proportion to the changes (a
 * share of a typical part, more for a big one). Parts whose clouds would touch or overlap share one cloud, drawn
 * round the outline of their padded boxes together (not one big rectangle round all of them), so changes far apart
 * get a cloud each, a cloud never swallows a change between two others, and no cloud's arcs reach into another.
 */
export function changeCloudsFromBoxes(input: readonly ChangeBox[], _tol = 1e-6): PolylineVertex[][] {
  const boxes = input.filter(finite);
  if (boxes.length === 0) return [];
  const sizes = boxes.map((b) => Math.max(b.maxX - b.minX, b.maxY - b.minY));
  const nonZero = sizes.filter((s) => s > 1e-9).sort((p, q) => p - q);
  const all = boxes.reduce(union);
  const extent = Math.max(all.maxX - all.minX, all.maxY - all.minY);
  const typical = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length / 2)] : extent * 0.05;
  const base = typical > 1e-9 ? typical * 0.15 : 1;
  const pads = sizes.map((s) => Math.max(base, s * 0.08));
  const rects = boxes.map((b, i) => grow(b, pads[i]));
  // Union-find over the padded boxes; a group's arcs are as long as its largest clear space (or longer round a
  // long outline), so the reach of every box is checked again with its group's arcs until no group grows.
  const parent = rects.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const groupsOf = () => {
    const groups = new Map<number, number[]>();
    rects.forEach((_, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); });
    return groups;
  };
  const chordOfGroup = (members: readonly number[]) => {
    const bb = members.map((i) => rects[i]).reduce(union);
    return Math.max(Math.max(...members.map((i) => pads[i])), (2 * (bb.maxX - bb.minX + bb.maxY - bb.minY)) / 200);
  };
  for (let round = 0; round < 20; round++) {
    const chordByRoot = new Map<number, number>();
    for (const [root, members] of groupsOf()) chordByRoot.set(root, chordOfGroup(members));
    const reach = rects.map((r, i) => grow(r, chordByRoot.get(find(i))! * BUMP));
    const order = reach.map((_, i) => i).sort((p, q) => reach[p].minX - reach[q].minX);
    let merged = false;
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      for (let oj = oi + 1; oj < order.length && reach[order[oj]].minX <= reach[i].maxX; oj++) {
        const j = order[oj];
        const ri = find(i), rj = find(j);
        if (ri === rj) continue;
        const a = reach[i], c = reach[j];
        if (a.minY <= c.maxY && a.maxY >= c.minY) { parent[rj] = ri; merged = true; }
      }
    }
    if (!merged) break;
  }
  const clouds: PolylineVertex[][] = [];
  for (const members of groupsOf().values()) {
    const chord = chordOfGroup(members);
    for (const loop of rectUnionOutline(members.map((i) => rects[i]))) clouds.push(cloudAlong(loop, chord));
  }
  return clouds;
}

/**
 * The outline of a set of rectangles (holes filled), counter-clockwise, without points on straight runs. More
 * than 600 rectangles in one cloud: the rectangle round them all.
 */
export function rectUnionOutline(rects: readonly ChangeBox[]): Point2D[][] {
  if (rects.length === 1 || rects.length > 600) {
    const b = rects.reduce(union);
    return [[{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }]];
  }
  const xs = [...new Set(rects.flatMap((r) => [r.minX, r.maxX]))].sort((p, q) => p - q);
  const ys = [...new Set(rects.flatMap((r) => [r.minY, r.maxY]))].sort((p, q) => p - q);
  const nx = xs.length - 1, ny = ys.length - 1;
  if (nx < 1 || ny < 1) return [];
  const filled = new Uint8Array(nx * ny);
  const at = (i: number, j: number) => j * nx + i;
  const index = (list: number[], v: number) => { let lo = 0, hi = list.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < v) lo = m + 1; else hi = m; } return lo; };
  for (const r of rects) {
    const i0 = index(xs, r.minX), i1 = index(xs, r.maxX), j0 = index(ys, r.minY), j1 = index(ys, r.maxY);
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) filled[at(i, j)] = 1;
  }
  // Fill holes: every empty cell not reachable from outside the grid becomes part of the cloud.
  const outside = new Uint8Array(nx * ny);
  const stack: number[] = [];
  const seed = (i: number, j: number) => { const k = at(i, j); if (!filled[k] && !outside[k]) { outside[k] = 1; stack.push(k); } };
  for (let i = 0; i < nx; i++) { seed(i, 0); seed(i, ny - 1); }
  for (let j = 0; j < ny; j++) { seed(0, j); seed(nx - 1, j); }
  while (stack.length > 0) {
    const k = stack.pop()!, i = k % nx, j = (k - i) / nx;
    if (i > 0) seed(i - 1, j);
    if (i < nx - 1) seed(i + 1, j);
    if (j > 0) seed(i, j - 1);
    if (j < ny - 1) seed(i, j + 1);
  }
  const solid = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && !outside[at(i, j)];
  // Directed boundary edges with the cloud on their left, between grid corners (keyed i,j).
  const next = new Map<string, Array<[number, number]>>();
  const edge = (i0: number, j0: number, i1: number, j1: number) => {
    const key = `${i0},${j0}`;
    const list = next.get(key);
    if (list) list.push([i1, j1]); else next.set(key, [[i1, j1]]);
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!solid(i, j)) continue;
    if (!solid(i, j - 1)) edge(i, j, i + 1, j);
    if (!solid(i + 1, j)) edge(i + 1, j, i + 1, j + 1);
    if (!solid(i, j + 1)) edge(i + 1, j + 1, i, j + 1);
    if (!solid(i - 1, j)) edge(i, j + 1, i, j);
  }
  const loops: Point2D[][] = [];
  for (const [startKey, outs] of next) {
    while (outs.length > 0) {
      const [si, sj] = startKey.split(',').map(Number);
      const corners: Array<[number, number]> = [[si, sj]];
      let cur: [number, number] = outs.pop()!;
      let prev: [number, number] = [si, sj];
      for (let guard = 0; guard < 4 * nx * ny + 8; guard++) {
        if (cur[0] === si && cur[1] === sj) break;
        corners.push(cur);
        const options = next.get(`${cur[0]},${cur[1]}`);
        if (!options || options.length === 0) break;
        // Where two cells only touch at a corner, turn right: each part keeps a simple outline of its own.
        const dx = cur[0] - prev[0], dy = cur[1] - prev[1];
        let pick = 0;
        if (options.length > 1) {
          const right = options.findIndex(([a, b]) => (a - cur[0]) === dy && (b - cur[1]) === -dx);
          if (right >= 0) pick = right;
        }
        prev = cur;
        cur = options.splice(pick, 1)[0];
      }
      const pts = corners.map(([i, j]) => ({ x: xs[i], y: ys[j] }));
      const simple = pts.filter((p, k) => {
        const a = pts[(k + pts.length - 1) % pts.length], b = pts[(k + 1) % pts.length];
        return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
      });
      if (simple.length >= 3) loops.push(simple);
    }
  }
  return loops;
}

/** The app's revision cloud (REVCLOUD's arcs) along a counter-clockwise outline, at any drawing scale. */
function cloudAlong(loop: readonly Point2D[], chord: number): PolylineVertex[] {
  // REVCLOUD keeps an arc at least one drawing unit long; scale small clouds (inch drawings, details) up and back.
  const k = chord < 1 && chord > 0 ? 1 / chord : 1;
  const verts = generateRevCloudVertices(loop.map((p) => ({ x: p.x * k, y: p.y * k })), chord * k, true);
  return k === 1 ? verts : verts.map((v) => ({ ...v, x: v.x / k, y: v.y / k }));
}

/**
 * Save change clouds in the drawing as revision clouds on layer REVISION_CLOUDS (made only now, red). A cloud that
 * is already saved there is not added again. Returns the drawing and how many clouds were added.
 */
export function addRevisionClouds(doc: CadDocument, clouds: readonly (readonly Point2D[])[]): { doc: CadDocument; added: number } {
  const key = (verts: readonly Point2D[]) => verts.map((v) => `${v.x.toFixed(6)},${v.y.toFixed(6)}`).join(';');
  const existing = new Set(doc.entities
    .filter((e): e is PolylineEntity => e.type === 'polyline' && isRevisionCloudLayer(e.layer))
    .map((e) => key(e.vertices)));
  const layerName = doc.layers.find((l) => isRevisionCloudLayer(l.name))?.name ?? REVISION_CLOUD_LAYER;
  const fresh: PolylineEntity[] = [];
  for (const cloud of clouds) {
    if (cloud.length < 3 || existing.has(key(cloud))) continue;
    existing.add(key(cloud));
    fresh.push({
      ...makeBaseProps(doc),
      layer: layerName,
      type: 'polyline',
      closed: true,
      vertices: cloud.map((v) => ({ x: v.x, y: v.y, bulge: (v as PolylineVertex).bulge ?? 0 })),
    } as PolylineEntity);
  }
  if (fresh.length === 0) return { doc, added: 0 };
  const withLayer = ensureLayer(doc, REVISION_CLOUD_LAYER, '#ff0000');
  const layers = withLayer === doc
    ? doc.layers
    : withLayer.layers.map((l) => isRevisionCloudLayer(l.name) ? { ...l, colorAci: 1, sourceTrueColor: undefined, linetype: 'CONTINUOUS' as const, linetypeName: undefined, printable: true } : l);
  return { doc: { ...doc, layers, entities: [...doc.entities, ...fresh] }, added: fresh.length };
}
