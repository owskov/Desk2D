/**
 * Nearly closed outlines for Split Parts: drawn chains (LINEs, arcs, open polylines) whose loose ends stop a small gap
 * short of closing an outline, e.g. a plate drawn without snapping. Detection only: nothing here changes geometry on
 * its own. `closeOutlineGaps` adds straight LINEs across exactly the gaps the user confirms.
 */
import {
  bboxFromPoints,
  distPointToSegment,
  pointInPolygon,
  polygonArea,
  sampleArc,
  sampleEllipticalArc,
  samplePolyline,
  type BBox,
  type Point2D,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  createId,
  makeBaseProps,
  sampleSplineEntity,
  type LineEntity,
} from '@core/index';
import { extractNestableParts, isNonCuttingLayer } from '@cam/index';

/** Widest gap offered for closing, in mm. */
export const OUTLINE_GAP_MAX_MM = 0.5;
/** Ends this close already join (the contour chaining tolerance of Split Parts / Nesting), in mm. */
const CHAIN_TOL_MM = 0.05;
/** Two loose ends whose lines run on the same way are side-by-side strokes, not the two sides of a gap. */
const SAME_DIRECTION_COS = Math.cos((15 * Math.PI) / 180);
/** A loose end joins a corner where lines meet only when it points into it (within 60°). */
const POINTS_INTO_COS = 0.5;
/** A single line closes on itself only across a gap of at most this share of its length (not a small open mark). */
const SELF_GAP_MAX_SHARE = 0.1;
/** More gaps than this with less than `DASHED_MIN_RUN_MM` of line per gap: dashed linework, not an outline. */
const DASHED_MAX_GAPS = 4;
const DASHED_MIN_RUN_MM = 10;
/**
 * At least this many gaps of about the same width, each one where a line runs straight on across it (no corner):
 * a dashed (hidden) line or circle, not an outline drawn without snapping.
 */
const DASHED_MIN_EVEN_GAPS = 3;
const STRAIGHT_ON_COS = Math.cos((12 * Math.PI) / 180);
/** Neighbourhoods with more loose ends than this are skipped (dense hatch-like junk). */
const MAX_NEIGHBOURS = 64;
/**
 * Work cap per piece of connected lines, in entities traced (a trace per candidate gap per round). The first round
 * always runs; later rounds only while they fit. A backstop for huge connected linework: there it can leave an outline
 * unreported (a missing warning, never a change).
 */
const PIECE_TRACE_BUDGET = 1_000_000;

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** A gap width (drawing units) in mm, for showing it next to the drawing units. */
export function gapLengthToMm(doc: CadDocument, length: number): number {
  return length * (UNIT_TO_MM[doc.settings.units] ?? 1);
}

export interface OutlineGap {
  /** Stable id from the drawn ends it joins. */
  id: string;
  from: Point2D;
  to: Point2D;
  /** Gap width in drawing units. */
  length: number;
  /** Layer of the line the gap continues (the closing LINE goes on it). */
  layer: string;
  /** Drawn entities ending at the gap. */
  entityIds: string[];
}

export interface OpenOutline {
  id: string;
  gaps: OutlineGap[];
  /** Every drawn entity of the outline (and lines meeting it). */
  entityIds: string[];
  bbox: BBox;
  /** The outline the gaps would close. */
  closedPolygon: Point2D[];
}

interface Edge {
  ent: CadEntity;
  pts: Point2D[];
  nodes: [number, number];
  length: number;
}

function openPath(ent: CadEntity): Point2D[] | null {
  switch (ent.type) {
    case 'line':
      return [ent.p1, ent.p2];
    case 'arc':
      return sampleArc(ent, undefined, 16);
    case 'polyline':
      return ent.closed ? null : samplePolyline(ent.vertices, false);
    case 'spline':
      return ent.closed ? null : sampleSplineEntity(ent, 24);
    case 'ellipse': {
      const isArc = ent.startAngle !== undefined && ent.endAngle !== undefined &&
        Math.abs(ent.endAngle - ent.startAngle) < Math.PI * 2 - 1e-4;
      return isArc ? sampleEllipticalArc(ent, 28) : null;
    }
    default:
      return null;
  }
}

const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);
const finite = (p: Point2D) => Number.isFinite(p.x) && Number.isFinite(p.y);

/**
 * Finds outlines that a few small gaps (up to `OUTLINE_GAP_MAX_MM`) keep from closing. A gap is offered only when
 * closing it closes a loop that was not closed yet and never divides a loop that is already closed (strokes drawn into
 * a closed plate); side-by-side strokes, small open marks, dashed linework and non-cutting layers are left out.
 */
export function findOpenOutlines(entities: readonly CadEntity[], doc: CadDocument): OpenOutline[] {
  const mm = UNIT_TO_MM[doc.settings.units] ?? 1;
  const tol = CHAIN_TOL_MM / mm;
  const gapTol = OUTLINE_GAP_MAX_MM / mm;

  // Drawn open lines on cutting layers, with their ends clustered into nodes.
  const edges: Edge[] = [];
  const nodes: Point2D[] = [];
  const nodeGrid = new Map<string, number[]>();
  const nodeAt = (p: Point2D): number => {
    const cx = Math.floor(p.x / tol);
    const cy = Math.floor(p.y / tol);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const n of nodeGrid.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(nodes[n], p) <= tol) return n;
      }
    }
    nodes.push(p);
    const key = `${cx},${cy}`;
    const list = nodeGrid.get(key);
    if (list) list.push(nodes.length - 1);
    else nodeGrid.set(key, [nodes.length - 1]);
    return nodes.length - 1;
  };
  const edgesByEnds = new Map<string, number[]>();
  for (const ent of entities) {
    if (isNonCuttingLayer(ent.layer)) continue;
    const pts = openPath(ent);
    if (!pts || pts.length < 2 || !pts.every(finite)) continue;
    let length = 0;
    for (let k = 1; k < pts.length; k++) length += dist(pts[k - 1], pts[k]);
    if (!(length > tol)) continue;
    const ends: [number, number] = [nodeAt(pts[0]), nodeAt(pts[pts.length - 1])];
    // A line drawn twice (on top of itself) counts once, so its ends stay loose where the outline is open.
    const pairKey = ends[0] < ends[1] ? `${ends[0]},${ends[1]}` : `${ends[1]},${ends[0]}`;
    const sameEnds = edgesByEnds.get(pairKey);
    const twin = sameEnds?.some((ei) => {
      const e = edges[ei];
      return Math.abs(e.length - length) <= tol && e.pts.length === pts.length &&
        e.pts.every((q, k) => dist(q, e.nodes[0] === ends[0] ? pts[k] : pts[pts.length - 1 - k]) <= tol);
    });
    if (twin) continue;
    if (sameEnds) sameEnds.push(edges.length);
    else edgesByEnds.set(pairKey, [edges.length]);
    edges.push({ ent, pts, nodes: ends, length });
  }
  if (edges.length === 0) return [];
  const degree = new Int32Array(nodes.length);
  for (const e of edges) {
    degree[e.nodes[0]]++;
    degree[e.nodes[1]]++;
  }

  // Loose ends: end `2·edge` is the start, `2·edge + 1` the end of an edge.
  const endPoint = (end: number) => (end & 1 ? edges[end >> 1].pts[edges[end >> 1].pts.length - 1] : edges[end >> 1].pts[0]);
  const endNode = (end: number) => edges[end >> 1].nodes[end & 1];
  const outward = (end: number): Point2D | null => {
    const ent = edges[end >> 1].ent;
    // An arc leaves its ends along its true tangent (from start to end the way it runs: counter-clockwise unless
    // flagged clockwise), not along a sampled chord.
    if (ent.type === 'arc') {
      const a = end & 1 ? ent.endAngle : ent.startAngle;
      const s = ent.clockwise ? -1 : 1;
      return end & 1 ? { x: -s * Math.sin(a), y: s * Math.cos(a) } : { x: s * Math.sin(a), y: -s * Math.cos(a) };
    }
    const pts = edges[end >> 1].pts;
    const tip = end & 1 ? pts[pts.length - 1] : pts[0];
    for (let k = 1; k < pts.length; k++) {
      const q = end & 1 ? pts[pts.length - 1 - k] : pts[k];
      const len = dist(tip, q);
      if (len > tol * 1e-3) return { x: (tip.x - q.x) / len, y: (tip.y - q.y) / len };
    }
    return null;
  };
  const loose: number[] = [];
  for (let end = 0; end < edges.length * 2; end++) if (degree[endNode(end)] === 1) loose.push(end);
  if (loose.length === 0) return [];
  const cellOf = (p: Point2D) => [Math.floor(p.x / gapTol), Math.floor(p.y / gapTol)];
  const looseGrid = new Map<string, number[]>();
  for (const end of loose) {
    const [cx, cy] = cellOf(endPoint(end));
    const key = `${cx},${cy}`;
    const list = looseGrid.get(key);
    if (list) list.push(end);
    else looseGrid.set(key, [end]);
  }
  const near = (grid: Map<string, number[]>, p: Point2D): number[] | null => {
    const [cx, cy] = cellOf(p);
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const v of grid.get(`${cx + dx},${cy + dy}`) ?? []) out.push(v);
    return out.length > MAX_NEIGHBOURS ? null : out;
  };

  // Connected pieces of drawn lines.
  const piece = new Int32Array(nodes.length);
  for (let n = 0; n < nodes.length; n++) piece[n] = n;
  const findPiece = (n: number): number => {
    while (piece[n] !== n) {
      piece[n] = piece[piece[n]];
      n = piece[n];
    }
    return n;
  };
  for (const e of edges) {
    const r0 = findPiece(e.nodes[0]);
    const r1 = findPiece(e.nodes[1]);
    if (r0 !== r1) piece[r0] = r1;
  }
  const pieceEdges = new Map<number, number[]>();
  for (let ei = 0; ei < edges.length; ei++) {
    const r = findPiece(edges[ei].nodes[0]);
    const list = pieceEdges.get(r);
    if (list) list.push(ei);
    else pieceEdges.set(r, [ei]);
  }
  const edgeBox = edges.map((e) => bboxFromPoints(e.pts));

  /** Whether the gap p→q crosses a drawn line of the given pieces away from its own two ends. */
  const crossesLine = (p: Point2D, q: Point2D, roots: number[]): boolean => {
    const minX = Math.min(p.x, q.x) - tol;
    const maxX = Math.max(p.x, q.x) + tol;
    const minY = Math.min(p.y, q.y) - tol;
    const maxY = Math.max(p.y, q.y) + tol;
    const rx = q.x - p.x;
    const ry = q.y - p.y;
    for (const root of new Set(roots)) {
      for (const ei of pieceEdges.get(root) ?? []) {
        const bb = edgeBox[ei];
        if (bb.maxX < minX || bb.minX > maxX || bb.maxY < minY || bb.minY > maxY) continue;
        const pts = edges[ei].pts;
        for (let k = 1; k < pts.length; k++) {
          const s0 = pts[k - 1];
          const sx = pts[k].x - s0.x;
          const sy = pts[k].y - s0.y;
          const den = rx * sy - ry * sx;
          if (Math.abs(den) < 1e-15) continue;
          const t = ((s0.x - p.x) * sy - (s0.y - p.y) * sx) / den;
          const u = ((s0.x - p.x) * ry - (s0.y - p.y) * rx) / den;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const hit = { x: p.x + rx * t, y: p.y + ry * t };
          if (dist(hit, p) > tol && dist(hit, q) > tol) return true;
        }
      }
    }
    return false;
  };

  // Candidate gaps from each loose end: to another loose end, or to a corner where lines meet that the end points into
  // (where an etch or bend line starts). Gaps that join a chain to itself come first: they are what closes an outline.
  interface Bridge { a: number; b: number; node: number; d: number; cross: boolean }
  const pairOk = (a: number, b: number): boolean => {
    const d = dist(endPoint(a), endPoint(b));
    if (!(d > tol && d <= gapTol)) return false;
    const da = outward(a);
    const db = outward(b);
    if (da && db && da.x * db.x + da.y * db.y > SAME_DIRECTION_COS) return false;
    if (a >> 1 === b >> 1) {
      const e = edges[a >> 1];
      if (e.pts.length <= 2 || d > SELF_GAP_MAX_SHARE * e.length) return false;
    }
    return true;
  };
  const meetGrid = new Map<string, number[]>();
  for (let n = 0; n < nodes.length; n++) {
    if (degree[n] < 2) continue;
    const [cx, cy] = cellOf(nodes[n]);
    const key = `${cx},${cy}`;
    const list = meetGrid.get(key);
    if (list) list.push(n);
    else meetGrid.set(key, [n]);
  }
  const used = new Set<number>();
  const bridges: Bridge[] = [];
  const targetOf = (br: Bridge) => (br.b >= 0 ? endPoint(br.b) : nodes[br.node]);
  /** Candidate gaps from loose end `a`, nearest first, within its own piece or to other pieces. */
  const candidatesFor = (a: number, samePiece: boolean): Bridge[] => {
    const p = endPoint(a);
    const own = findPiece(endNode(a));
    const out: Bridge[] = [];
    for (const b of near(looseGrid, p) ?? []) {
      if (b === a || used.has(b) || (findPiece(endNode(b)) === own) !== samePiece || !pairOk(a, b)) continue;
      if (crossesLine(p, endPoint(b), [own, findPiece(endNode(b))])) continue;
      out.push({ a, b, node: endNode(b), d: dist(p, endPoint(b)), cross: !samePiece });
    }
    const dir = outward(a);
    if (dir) {
      for (const n of near(meetGrid, p) ?? []) {
        if ((findPiece(n) === own) !== samePiece) continue;
        const d = dist(p, nodes[n]);
        if (!(d > tol && d <= gapTol) || ((nodes[n].x - p.x) * dir.x + (nodes[n].y - p.y) * dir.y) / d < POINTS_INTO_COS) continue;
        if (crossesLine(p, nodes[n], [own, findPiece(n)])) continue;
        out.push({ a, b: -1, node: n, d, cross: !samePiece });
      }
    }
    return out.sort((x, y) => x.d - y.d || y.b - x.b || x.node - y.node);
  };
  const tempLine = (br: Bridge, k: number): CadEntity =>
    ({ ...makeBaseProps(doc), id: `${BRIDGE_PREFIX}${k}`, type: 'line', p1: { ...endPoint(br.a) }, p2: { ...targetOf(br) } }) as CadEntity;
  const traceLoops = (ents: CadEntity[]) => extractNestableParts({ ...doc, entities: ents }, undefined, TRACE_OPTS).parts;
  const areaOf = (ring: readonly Point2D[]) => Math.abs(polygonArea(ring));
  /** Strictly inside `ring` (points on its boundary, e.g. a shared corner or edge, do not count). */
  const strictlyInside = (p: Point2D, ring: readonly Point2D[]) => {
    if (!pointInPolygon(p, ring)) return false;
    for (let k = 0; k < ring.length; k++) if (distPointToSegment(p, ring[k], ring[(k + 1) % ring.length]) <= tol) return false;
    return true;
  };
  /** Two loops apart from each other: they may share corners or edges (plates drawn on a common line), never area. */
  const apart = (a: readonly Point2D[], b: readonly Point2D[]) => {
    const ba = bboxFromPoints(a);
    const bb = bboxFromPoints(b);
    if (ba.maxX < bb.minX || bb.maxX < ba.minX || ba.maxY < bb.minY || bb.maxY < ba.minY) return true;
    const mid = (ring: readonly Point2D[], k: number) => ({ x: (ring[k].x + ring[(k + 1) % ring.length].x) / 2, y: (ring[k].y + ring[(k + 1) % ring.length].y) / 2 });
    for (let k = 0; k < a.length; k++) if (strictlyInside(a[k], b) || strictlyInside(mid(a, k), b)) return false;
    for (let k = 0; k < b.length; k++) if (strictlyInside(b[k], a) || strictlyInside(mid(b, k), a)) return false;
    return true;
  };

  // Gaps within one piece of connected lines: of the possible gaps (an end may stop near several: the other side of a
  // corner, an etch line ending nearby, the corner where an etch line starts), take the one that closes the largest
  // outline; further gaps only while they grow that outline or close another outline apart from every loop already
  // closed (two plates drawn on a common line). A gap that closes just an etch line or a stroke inside an outline, or
  // divides a closed plate, does neither.
  const looseByPiece = new Map<number, number[]>();
  for (const a of loose) {
    const r = findPiece(endNode(a));
    const list = looseByPiece.get(r);
    if (list) list.push(a);
    else looseByPiece.set(r, [a]);
  }
  for (const [root, ends] of looseByPiece) {
    if (ends.length > MAX_NEIGHBOURS) continue;
    const pending: Bridge[] = [];
    for (const a of ends) for (const c of candidatesFor(a, true)) if (c.b < 0 || a < c.b) pending.push(c);
    if (pending.length === 0) continue;
    const drawn = (pieceEdges.get(root) ?? []).map((ei) => edges[ei].ent);
    const accepted: Bridge[] = [];
    let loops = traceLoops(drawn).map((part) => part.outerPolygon);
    let current = Math.max(0, ...loops.map(areaOf));
    let work = drawn.length;
    for (let round = 0; round < MAX_NEIGHBOURS; round++) {
      const open = pending.filter((c) => !used.has(c.a) && !(c.b >= 0 && used.has(c.b))).length;
      const cost = open * (drawn.length + accepted.length + 1);
      if (round > 0 && work + cost > PIECE_TRACE_BUDGET) break;
      work += cost;
      // Growing the largest outline wins (largest first). Otherwise every gap closing an outline apart from all loops
      // (nearest first, and apart from each other) is taken in one round: two plates drawn on common lines.
      let best: { c: Bridge; area: number; loops: Point2D[][] } | null = null;
      const separate: Array<{ c: Bridge; rings: Point2D[][] }> = [];
      for (const c of pending) {
        if (used.has(c.a) || (c.b >= 0 && used.has(c.b))) continue;
        const id = `${BRIDGE_PREFIX}${accepted.length}`;
        const parts = traceLoops([...drawn, ...[...accepted, c].map(tempLine)]);
        const area = Math.max(0, ...parts.map((part) => areaOf(part.outerPolygon)));
        if (area > current * (1 + 1e-6) + tol * tol) {
          if (!best || area > best.area * (1 + 1e-9) || (area >= best.area * (1 - 1e-9) && c.d < best.c.d)) {
            best = { c, area, loops: parts.map((part) => part.outerPolygon) };
          }
          continue;
        }
        const rings = parts.filter((part) => part.sourceEntityIds.includes(id) && areaOf(part.outerPolygon) > tol * tol)
          .map((part) => part.outerPolygon);
        if (rings.length > 0 && rings.every((ring) => loops.every((other) => apart(ring, other)))) separate.push({ c, rings });
      }
      const take = (c: Bridge) => {
        accepted.push(c);
        used.add(c.a);
        if (c.b >= 0) used.add(c.b);
      };
      if (best) {
        take(best.c);
        current = Math.max(current, best.area);
        loops = best.loops;
        continue;
      }
      if (separate.length === 0) break;
      separate.sort((x, y) => x.c.d - y.c.d);
      const taken: Point2D[][] = [];
      for (const { c, rings } of separate) {
        if (used.has(c.a) || (c.b >= 0 && used.has(c.b))) continue;
        if (!rings.every((ring) => taken.every((other) => apart(ring, other)))) continue;
        take(c);
        taken.push(...rings);
      }
      loops = traceLoops([...drawn, ...accepted.map(tempLine)]).map((part) => part.outerPolygon);
      current = Math.max(current, ...loops.map(areaOf));
    }
    bridges.push(...accepted);
  }
  // Gaps between pieces (an outline drawn as separate lines): loose ends that are each other's nearest, or a loose end
  // pointing into a corner of another piece.
  const choice = new Map<number, Bridge>();
  for (const a of loose) {
    if (used.has(a)) continue;
    const c = candidatesFor(a, false)[0];
    if (c) choice.set(a, c);
  }
  for (const [a, c] of choice) {
    if (c.b < 0) {
      bridges.push(c);
      used.add(a);
    } else if (a < c.b && choice.get(c.b)?.b === a) {
      bridges.push(c);
      used.add(a);
      used.add(c.b);
    }
  }
  if (bridges.length === 0) return [];

  // Pieces the gaps would join, and whether a gap closes a loop there.
  const joined = new Int32Array(nodes.length);
  for (let n = 0; n < nodes.length; n++) joined[n] = findPiece(n);
  const findJoined = (n: number): number => {
    while (joined[n] !== n) {
      joined[n] = joined[joined[n]];
      n = joined[n];
    }
    return n;
  };
  const closes = new Set<number>();
  for (const br of bridges) {
    const ra = findJoined(endNode(br.a));
    const rb = findJoined(br.node);
    if (ra === rb) closes.add(ra);
    else {
      joined[ra] = rb;
      if (closes.has(ra)) closes.add(rb);
    }
  }
  const groups = new Map<number, Bridge[]>();
  for (const br of bridges) {
    const r = findJoined(endNode(br.a));
    if (!closes.has(r)) continue;
    const list = groups.get(r);
    if (list) list.push(br);
    else groups.set(r, [br]);
  }

  const gapOf = (br: Bridge): OutlineGap => {
    const from = endPoint(br.a);
    const to = br.b >= 0 ? endPoint(br.b) : nodes[br.node];
    const ea = edges[br.a >> 1].ent;
    return {
      id: `${ea.id}#${br.a & 1}|${br.b >= 0 ? `${edges[br.b >> 1].ent.id}#${br.b & 1}` : `@${to.x.toFixed(6)},${to.y.toFixed(6)}`}`,
      from,
      to,
      length: dist(from, to),
      layer: ea.layer,
      entityIds: br.b >= 0 ? [ea.id, edges[br.b >> 1].ent.id] : [ea.id],
    };
  };
  const bridgeLine = (br: Bridge, k: number): CadEntity => ({ ...gapLine(doc, gapOf(br)), id: `${BRIDGE_PREFIX}${k}` });
  /** Every gap the same width (within 15 %), each where a line runs straight on across it from both sides. */
  const isEvenlyDashed = (group: Bridge[]): boolean => {
    const widths = group.map((br) => br.d);
    if (Math.max(...widths) > Math.min(...widths) * 1.15) return false;
    return group.every((br) => {
      if (br.b < 0) return false;
      const da = outward(br.a);
      const db = outward(br.b);
      if (!da || !db || da.x * db.x + da.y * db.y > -STRAIGHT_ON_COS) return false;
      const p = endPoint(br.a);
      const q = endPoint(br.b);
      return ((q.x - p.x) * da.x + (q.y - p.y) * da.y) / br.d >= STRAIGHT_ON_COS;
    });
  };
  const insideLoop = (p: Point2D, loops: Point2D[][]) => loops.some((ring) => {
    if (!pointInPolygon(p, ring)) return false;
    for (let k = 0; k < ring.length; k++) if (distPointToSegment(p, ring[k], ring[(k + 1) % ring.length]) <= tol) return false;
    return true;
  });

  const outlines: OpenOutline[] = [];
  for (const [root, group] of groups) {
    const edgeIds: number[] = [];
    for (const [pr, list] of pieceEdges) if (findJoined(pr) === root) edgeIds.push(...list);
    const drawn = edgeIds.map((ei) => edges[ei].ent);
    let runLength = 0;
    for (const ei of edgeIds) runLength += edges[ei].length;
    if (group.length > DASHED_MAX_GAPS && runLength / group.length < DASHED_MIN_RUN_MM / mm) continue;
    if (group.length >= DASHED_MIN_EVEN_GAPS && isEvenlyDashed(group)) continue;
    // Never divide a loop: drop a gap between pieces that lies inside a loop the lines (with the other gaps) already
    // close, e.g. two strokes nearly meeting inside a plate. Widest gaps are tried first.
    let kept = [...group].sort((x, y) => (x.b < 0 ? 0 : 1) - (y.b < 0 ? 0 : 1) || y.d - x.d);
    for (let changed = true; changed && kept.length > 0;) {
      changed = false;
      for (const br of kept) {
        if (!br.cross) continue;
        const others = kept.filter((o) => o !== br).map(bridgeLine);
        const loops = extractNestableParts({ ...doc, entities: [...drawn, ...others] }, undefined, TRACE_OPTS).parts.map((p) => p.outerPolygon);
        if (loops.length === 0) continue;
        const p = endPoint(br.a);
        const q = br.b >= 0 ? endPoint(br.b) : nodes[br.node];
        if ([0.25, 0.5, 0.75].some((t) => insideLoop({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, loops))) {
          kept = kept.filter((o) => o !== br);
          changed = true;
          break;
        }
      }
    }
    if (kept.length === 0) continue;
    // The outlines the gaps close, as Split Parts / Nesting trace them once the closing lines are drawn: only gaps on
    // such an outline are offered.
    const traced = extractNestableParts({ ...doc, entities: [...drawn, ...kept.map(bridgeLine)] }, undefined, TRACE_OPTS)
      .parts.filter((p) => p.sourceEntityIds.some((id) => id.startsWith(BRIDGE_PREFIX)));
    if (traced.length === 0) continue;
    // One outline per traced loop (two plates on a common line are two outlines); a gap on several loops goes to the
    // largest of them.
    traced.sort((x, y) => Math.abs(polygonArea(y.outerPolygon)) - Math.abs(polygonArea(x.outerPolygon)));
    const taken = new Set<number>();
    for (const part of traced) {
      const own: number[] = [];
      for (const id of part.sourceEntityIds) {
        if (!id.startsWith(BRIDGE_PREFIX)) continue;
        const k = Number(id.slice(BRIDGE_PREFIX.length));
        if (!taken.has(k)) {
          taken.add(k);
          own.push(k);
        }
      }
      if (own.length === 0) continue;
      const gaps = own.map((k) => gapOf(kept[k])).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
      outlines.push({
        id: gaps[0].id,
        gaps,
        entityIds: [...new Set(part.sourceEntityIds.filter((id) => !id.startsWith(BRIDGE_PREFIX)))],
        bbox: bboxFromPoints(part.outerPolygon),
        closedPolygon: part.outerPolygon,
      });
    }
  }
  return outlines.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

const BRIDGE_PREFIX = '__outline-gap-';
const TRACE_OPTS = { groupHoles: false, autoChainOpenContours: true, resolveBlocks: false, excludeNonCuttingLayers: false } as const;

function gapLine(doc: CadDocument, gap: OutlineGap): LineEntity {
  return { ...makeBaseProps(doc), type: 'line', layer: gap.layer, p1: { ...gap.from }, p2: { ...gap.to } } as LineEntity;
}

/**
 * The straight LINEs that close the confirmed gaps, one per gap, on the layer (and colour / linetype) of the line each
 * gap continues. New ids every call: build them once and add those exact lines.
 */
export function outlineGapLines(doc: CadDocument, gaps: readonly OutlineGap[]): LineEntity[] {
  const lines: LineEntity[] = [];
  const seen = new Set<string>();
  for (const gap of gaps) {
    if (seen.has(gap.id)) continue;
    seen.add(gap.id);
    const source = doc.entities.find((e) => e.id === gap.entityIds[0]);
    const line = gapLine(doc, gap);
    lines.push(source
      ? { ...line, id: createId(), color: source.color, linetype: source.linetype, lineweight: source.lineweight, ltscale: source.ltscale }
      : { ...line, id: createId() });
  }
  return lines;
}

/** Draws a straight LINE across each confirmed gap (see `outlineGapLines`). Returns the new drawing and the added ids. */
export function closeOutlineGaps(doc: CadDocument, gaps: readonly OutlineGap[]): { doc: CadDocument; addedIds: string[] } {
  const added = outlineGapLines(doc, gaps);
  return { doc: { ...doc, entities: [...doc.entities, ...added] }, addedIds: added.map((e) => e.id) };
}
