import { arcSweepCCW, bboxFromArc, bboxFromRect, bboxUnion, isAngleOnArc, closestPointOnArc, distPointToSegment, isBBoxValid, normalizeAngle, polarPoint, type BBox, type CurvePrimitive, type Point2D } from '@geom/index';
import { entityBBox, entityToPrimitives } from './entityOps';
import { getCachedPolylineTessellatedCurves, getCachedRegionSnapData } from './regionSnap';
import type { CadDocument, CadEntity, CircleEntity, PolylineEntity, RegionEntity } from './types';
import { mmPerUnit } from './v4SymbolLibrary';

type Arc = Extract<CurvePrimitive, {kind: 'arc'}>;
const turn = 2 * Math.PI;

/** Require coverage of the entire circumference, not just a sum of sweeps.
 * A pair of overlapping arcs can have a total sweep of 360° and still be open. */
function complete(arcs: Arc[]) {
  const spans: [number, number][] = [];
  for (const a of arcs) {
    const raw = Math.abs(a.endAngle - a.startAngle);
    if (raw < 1e-12 || raw > turn + 1e-9) return false;
    if (Math.abs(raw - turn) < 1e-9) return arcs.length === 1;
    const from = normalizeAngle(a.clockwise ? a.endAngle : a.startAngle);
    const to = normalizeAngle(a.clockwise ? a.startAngle : a.endAngle);
    if (from > to) spans.push([from, turn], [0, to]);
    else spans.push([from, to]);
  }
  let end = 0;
  for (const [a,b] of spans.sort((a,b) => a[0]-b[0] || a[1]-b[1])) {
    if (Math.abs(a - end) > 1e-8) return false;
    end = b;
  }
  return Math.abs(end - turn) <= 1e-8;
}

/** Virtual measurement-only decomposition of a region into its exact/recognized circles, arcs, straight edges and ellipses. */
function expandRegionForMeasurement(region: RegionEntity): CadEntity[] {
  const snap = getCachedRegionSnapData(region);
  const out: CadEntity[] = [];
  const base = {
    id: region.id,
    layer: region.layer,
    color: region.color,
    linetype: region.linetype,
    lineweight: region.lineweight,
    ltscale: region.ltscale,
  };
  let hasEllipse = false;
  for (const c of snap.curves) {
    if (c.kind === 'circle') {
      out.push({ ...base, type: 'circle', center: c.center, radius: c.radius });
    } else if (c.kind === 'arc') {
      out.push({
        ...base,
        type: 'arc',
        center: c.center,
        radius: c.radius,
        startAngle: c.startAngle,
        endAngle: c.endAngle,
        clockwise: c.clockwise,
      });
    } else if (c.kind === 'ellipse') {
      hasEllipse = true;
      out.push({
        ...base,
        type: 'ellipse',
        center: c.center,
        rx: c.rx,
        ry: c.ry,
        rotation: c.rotation,
        ...(c.startAngle !== undefined && c.endAngle !== undefined ? { startAngle: c.startAngle, endAngle: c.endAngle } : {}),
      });
    }
  }
  const se = snap.straightEdges;
  for (let i = 0; i < se.length; i += 8) {
    out.push({ ...base, type: 'line', p1: { x: se[i], y: se[i + 1] }, p2: { x: se[i + 2], y: se[i + 3] } });
  }
  if (!hasEllipse && snap.smoothEdges.length > 0) {
    const sm = snap.smoothEdges;
    for (let i = 0; i < sm.length; i += 8) {
      out.push({ ...base, type: 'spline', points: [{ x: sm[i], y: sm[i + 1] }, { x: sm[i + 2], y: sm[i + 3] }], closed: false });
    }
  }
  return out;
}

/** Virtual measurement-only decomposition of a tessellated straight-segment polyline with recognized circles/arcs (e.g. DWG region loop). */
function expandTessellatedPolylineForMeasurement(poly: PolylineEntity): CadEntity[] | null {
  const tess = getCachedPolylineTessellatedCurves(poly);
  if (tess.length === 0) return null;
  const base = {
    id: poly.id,
    layer: poly.layer,
    color: poly.color,
    linetype: poly.linetype,
    lineweight: poly.lineweight,
    ltscale: poly.ltscale,
  };
  if (tess.length === 1 && tess[0].kind === 'circle') {
    return [{ ...base, type: 'circle', center: tess[0].center, radius: tess[0].radius }];
  }
  const verts = poly.vertices;
  const rawLen = verts.length;
  const dupEnd =
    Boolean(poly.closed) &&
    rawLen >= 4 &&
    Math.hypot(verts[rawLen - 1].x - verts[0].x, verts[rawLen - 1].y - verts[0].y) <= 1e-6;
  const n = dupEnd ? rawLen - 1 : rawLen;
  const segCount = poly.closed ? n : n - 1;
  const covered = new Uint8Array(segCount);
  const out: CadEntity[] = [];
  for (const c of tess) {
    if (c.kind === 'circle') {
      covered.fill(1);
      out.push({ ...base, type: 'circle', center: c.center, radius: c.radius });
    } else {
      for (let k = 0; k < c.edgeCount; k++) covered[(c.startVertex + k) % n] = 1;
      out.push({
        ...base,
        type: 'arc',
        center: c.center,
        radius: c.radius,
        startAngle: c.startAngle,
        endAngle: c.endAngle,
        clockwise: c.clockwise,
      });
    }
  }
  for (let i = 0; i < segCount; i++) {
    if (covered[i]) continue;
    const a = verts[i];
    const b = verts[(i + 1) % n];
    out.push({ ...base, type: 'line', p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } });
  }
  return out;
}

/** Virtual geometry for measurement only. Retain the imported entities and their
 * identities in the drawing, including individual arcs in a split circle, regions and tessellated circular polylines. */
export function recogniseRoundFeatures(doc: CadDocument, geometry: CadEntity[], tol: number): CadEntity[] {
  let baseGeom = geometry;
  let expandedAny = false;
  for (const e of geometry) {
    if (e.type === 'region' || (e.type === 'polyline' && getCachedPolylineTessellatedCurves(e).length > 0)) {
      expandedAny = true;
      break;
    }
  }
  if (expandedAny) {
    const next: CadEntity[] = [];
    for (const e of geometry) {
      if (e.type === 'region') {
        next.push(...expandRegionForMeasurement(e));
      } else if (e.type === 'polyline') {
        const tess = expandTessellatedPolylineForMeasurement(e);
        if (tess) next.push(...tess);
        else next.push(e);
      } else {
        next.push(e);
      }
    }
    baseGeom = next;
  }

  const groups = new Map<string, { sources: CadEntity[]; arcs: Arc[] }>();
  const key = (a: Arc) => [a.center.x,a.center.y,a.radius].map(n => Math.round(n / tol)).join(',');
  for (const e of baseGeom) {
    if (e.type !== 'arc' && !(e.type === 'polyline' && e.vertices.some(p => p.bulge))) continue;
    const parts = entityToPrimitives(e,doc);
    if (!parts.length || !parts.every((p): p is Arc => p.kind === 'arc')) continue;
    const groupKey = key(parts[0]);
    if (!parts.every(a => key(a) === groupKey)) continue;
    const group = groups.get(groupKey) ?? {sources: [], arcs: []};
    group.sources.push(e);
    for (const a of parts) group.arcs.push(a);
    groups.set(groupKey,group);
  }
  const replaced = new Set<CadEntity>();
  const circles: CircleEntity[] = [];
  for (const {sources,arcs} of groups.values()) {
    if (!complete(arcs)) continue;
    for (const e of sources) replaced.add(e);
    const {center,radius} = arcs[0];
    circles.push({...sources[0], type:'circle', center, radius});
  }
  return replaced.size ? [...baseGeom.filter(e => !replaced.has(e)), ...circles] : baseGeom;
}

type Edge = {a: Point2D; b: Point2D; arc?: Arc};

/** Odd/even containment across the outline and any internal cuts. An arc
 * replaces its chord by toggling the area in the circular segment. */
function containsHole(edges: Edge[], hole: CircleEntity, tol: number, roundBlank: boolean) {
  const p = hole.center;
  let inside = roundBlank;
  for (const {a,b,arc} of edges) {
    const distance = arc ? closestPointOnArc(p,arc).dist : distPointToSegment(p,a,b);
    if (distance <= hole.radius + tol) return false;
    // Both parity tests must use the same side of the chord. On the chord
    // itself break ties as if p were just to the right, then just above.
    const dx = b.x-a.x, dy = b.y-a.y;
    const cross = dx*(p.y-a.y)-dy*(p.x-a.x);
    const left = cross === 0 ? (dy === 0 ? dx > 0 : dy < 0) : cross > 0;
    if ((a.y > p.y) !== (b.y > p.y) && left === (dy > 0)) inside = !inside;
    if (arc && left === !!arc.clockwise && Math.hypot(p.x-arc.center.x,p.y-arc.center.y) < arc.radius) inside = !inside;
  }
  return inside;
}

/** A slot may be wholly inside a flange even when a corner of its box is not.
 * On an arc the farthest point is an endpoint or the outward radial extremum. */
export function insideBlank(e: CadEntity, blank: CircleEntity, doc: CadDocument, tol: number) {
  const dist = (p: Point2D) => Math.hypot(p.x-blank.center.x,p.y-blank.center.y);
  if (e.type === 'circle') {
    if (dist(e.center) <= tol && Math.abs(e.radius-blank.radius) <= tol) return true;
    return dist(e.center)+e.radius < blank.radius-tol;
  }
  const inside = (p: Point2D) => dist(p) < blank.radius-tol;
  if (e.type !== 'line' && e.type !== 'polyline' && e.type !== 'arc') {
    const b = entityBBox(e,doc);
    return Math.hypot(Math.max(Math.abs(b.minX-blank.center.x),Math.abs(b.maxX-blank.center.x)),
      Math.max(Math.abs(b.minY-blank.center.y),Math.abs(b.maxY-blank.center.y))) < blank.radius-tol;
  }
  return entityToPrimitives(e,doc).every(c => {
    if (c.kind === 'segment') return inside(c.p1) && inside(c.p2);
    if (c.kind !== 'arc') return false;
    const angle = Math.atan2(c.center.y-blank.center.y,c.center.x-blank.center.x);
    if (isAngleOnArc(angle,c.startAngle,c.endAngle,c.clockwise)) return dist(c.center)+c.radius < blank.radius-tol;
    return inside(polarPoint(c.center,c.radius,c.startAngle)) && inside(polarPoint(c.center,c.radius,c.endAngle));
  });
}

/** Concentric bores can describe a counterbore. Other intersecting circles
 * cannot safely be treated as independent holes. */
export function inspectHoles(holes: CircleEntity[], tol: number) {
  // Use the same physical distance for copies and conflicts. Keep a stable
  // representative even if the importer reverses the order of the records.
  const sorted = [...holes].sort((a,b) => (a.center.x-a.radius)-(b.center.x-b.radius)
    || a.center.y-b.center.y || a.radius-b.radius || a.center.x-b.center.x);
  const duplicates = new Set<CircleEntity>();
  for (let i=0; i<sorted.length; i++) {
    const a = sorted[i];
    if (duplicates.has(a)) continue;
    for (let j=i+1; j<sorted.length; j++) {
      const b = sorted[j];
      if (b.center.x-b.radius > a.center.x+a.radius+tol) break;
      const d = Math.hypot(a.center.x-b.center.x,a.center.y-b.center.y);
      if (d <= tol) {
        if (Math.abs(a.radius-b.radius) <= tol) duplicates.add(b);
      } else if (d <= a.radius+b.radius+tol) return {overlap:true,duplicates};
    }
  }
  return {overlap:false,duplicates};
}

type Vertex = Point2D & {id: number; incident: Set<Link>};
type Link = {a: Vertex; b: Vertex; arc?: Arc};
type Segment = Extract<CurvePrimitive, {kind: 'segment'}>;

function lineSpan(segment: Segment, box: BBox, tol: number) {
  let {p1:a,p2:b} = segment;
  const axis = Math.abs(b.x-a.x) >= Math.abs(b.y-a.y) ? 'x' : 'y';
  const other = axis === 'x' ? 'y' : 'x';
  if (a[axis] > b[axis]) [a,b] = [b,a];
  if (b[axis]-a[axis] <= tol) return;
  const slope = (b[other]-a[other])/(b[axis]-a[axis]);
  // Work relative to the part, even for survey coordinates far from zero.
  const x = a.x-box.minX, y = a.y-box.minY;
  const intercept = axis==='x' ? y-slope*x : x-slope*y;
  const key = [axis,Math.round(slope*1e10),Math.round(intercept/tol)].join(',');
  return {key,axis,a,b} as const;
}

/** Use the same physical spans for containment and reflection. Keep adjacent
 * endpoints in the profile graph for connectivity. For reflection the split
 * positions along a straight side are immaterial. Never edit a DXF primitive. */
export function segmentCoverage(input: Segment[], box: BBox, tol: number, mergeTouching = false) {
  const groups = new Map<string, Segment[]>();
  for (const segment of input) {
    const span = lineSpan(segment,box,tol);
    if (!span) continue;
    const {key,a,b} = span;
    const group = groups.get(key) ?? [];
    group.push({kind:'segment',p1:a,p2:b});
    groups.set(key,group);
  }
  const spans: Segment[] = [];
  let duplicates = false;
  for (const [key,group] of groups) {
    const axis = key[0] === 'x' ? 'x' : 'y';
    group.sort((p,q)=>p.p1[axis]-q.p1[axis]);
    let written = 0;
    let current = group[0];
    for (let i=1;i<group.length;i++) {
      const next = group[i];
      const gap = next.p1[axis]-current.p2[axis];
      if (gap < -tol || (mergeTouching && gap <= tol)) {
        if (gap < -tol) duplicates = true;
        if (next.p2[axis] > current.p2[axis]) current.p2 = next.p2;
      } else {
        group[written++] = current;
        current = next;
      }
    }
    group[written++] = current;
    group.length = written;
    for (const span of group) spans.push(span);
  }
  function covers(segment: Segment) {
    const span = lineSpan(segment,box,tol);
    if (!span) return false;
    const {key,axis,a,b} = span;
    const group = groups.get(key);
    if (!group) return false;
    // Find the last merged interval beginning at or before this segment.
    let lo = 0, hi = group.length;
    while (lo < hi) {
      const mid = (lo+hi) >>> 1;
      if (group[mid].p1[axis] <= a[axis]+tol) lo = mid+1;
      else hi = mid;
    }
    return lo > 0 && group[lo-1].p2[axis] >= b[axis]-tol;
  }
  return {spans,duplicates,covers};
}

/** Click selection can reach only the uppermost of coincident entities.
 * Require coverage of every primitive before ignoring an unpicked copy. */
export function selectionCoverage(doc: CadDocument, selected: CadEntity[], box: BBox, tol: number) {
  const segments: Segment[] = [];
  const round = new Set<string>();
  const roundKey = (c: Extract<CurvePrimitive,{kind:'arc'|'circle'}>) => {
    const values = [c.center.x-box.minX,c.center.y-box.minY,c.radius];
    if (c.kind === 'arc') {
      const start = c.clockwise ? c.endAngle : c.startAngle;
      const end = c.clockwise ? c.startAngle : c.endAngle;
      for (const angle of [start,end,start+arcSweepCCW(start,end)/2]) {
        values.push(c.radius*Math.cos(angle),c.radius*Math.sin(angle));
      }
    }
    return values.map(v=>Math.round(v/tol)).join(',');
  };
  const supported = (e: CadEntity) => e.type==='line' || e.type==='polyline' || e.type==='circle' || e.type==='arc';
  for (const e of selected) {
    if (!supported(e)) continue;
    for (const c of entityToPrimitives(e,doc)) {
      if (c.kind==='segment') segments.push(c);
      else if (c.kind==='arc' || c.kind==='circle') round.add(roundKey(c));
    }
  }
  const lines = segmentCoverage(segments,box,tol,true);
  return (e: CadEntity) => {
    if (!supported(e)) return false;
    const pieces = entityToPrimitives(e,doc);
    return pieces.length>0 && pieces.every(c => c.kind==='segment' ? lines.covers(c) :
      (c.kind==='circle' || c.kind==='arc') && round.has(roundKey(c)));
  };
}

/** Build a measurement-only graph. Overplotted lines must not invert the
 * material test, and loose bends and marks must not act as cutting edges. */
function profileGraph(doc: CadDocument, geometry: CadEntity[], box: BBox, tol: number, join: number) {
  const nodes = new Map<string, Vertex[]>();
  const vertices: Vertex[] = [];
  const vertex = (p: Point2D): Vertex => {
    const x = Math.floor(p.x/join), y = Math.floor(p.y/join);
    for (let dx=-1; dx<=1; dx++) for (let dy=-1; dy<=1; dy++) {
      const match = nodes.get((x+dx)+','+(y+dy))?.find(n => Math.hypot(n.x-p.x,n.y-p.y) <= join);
      if (match) return match;
    }
    const key = x+','+y;
    const cell = nodes.get(key) ?? [];
    const v = {x:p.x,y:p.y,id:vertices.length,incident:new Set<Link>()};
    vertices.push(v);
    cell.push(v);
    nodes.set(key,cell);
    return v;
  };
  const unsupported: BBox[] = [];
  const segments: Segment[] = [];
  const arcs = new Map<string, Edge>();
  let duplicates = false;
  for (const e of geometry) {
    if (e.type === 'circle') continue;
    if (e.type !== 'line' && e.type !== 'polyline' && e.type !== 'arc') {
      const b = entityBBox(e,doc);
      if (isBBoxValid(b)) unsupported.push(b);
      continue;
    }
    for (const c of entityToPrimitives(e,doc)) {
      if (c.kind === 'arc') {
        const a = vertex(polarPoint(c.center,c.radius,c.startAngle));
        const b = vertex(polarPoint(c.center,c.radius,c.endAngle));
        const start = c.clockwise ? c.endAngle : c.startAngle;
        const mid = polarPoint(c.center,c.radius,start+arcSweepCCW(start,c.clockwise ? c.startAngle : c.endAngle)/2);
        const key = [Math.min(a.id,b.id),Math.max(a.id,b.id),Math.round(mid.x/tol),Math.round(mid.y/tol)].join(',');
        if (arcs.has(key)) duplicates = true;
        else arcs.set(key,{a,b,arc:c});
      } else if (c.kind === 'segment') {
        segments.push(c);
      }
    }
  }
  const graph = new Set<Link>();
  function add(edge: Edge) {
    const a = vertex(edge.a), b = vertex(edge.b);
    if (a === b) return;
    const link = {a,b,arc:edge.arc};
    graph.add(link);
    a.incident.add(link);
    b.incident.add(link);
  }
  for (const arc of arcs.values()) add(arc);
  const coverage = segmentCoverage(segments,box,tol);
  duplicates ||= coverage.duplicates;
  for (const {p1:a,p2:b} of coverage.spans) add({a,b});

  // Peel dangling paths, including marks attached to one contour vertex.
  // Never use them to complete the bounds of a broken or missing outline.
  const loose: Link[] = [];
  const pending = vertices.filter(v=>v.incident.size===1);
  while (pending.length) {
    const v = pending.pop()!;
    for (const link of v.incident) {
      graph.delete(link);
      loose.push(link);
      link.a.incident.delete(link);
      link.b.incident.delete(link);
      const other = link.a===v ? link.b : link.a;
      if (other.incident.size===1) pending.push(other);
    }
  }
  const ambiguous = vertices.some(v=>v.incident.size>2);
  return {graph, loose, unsupported, duplicates, ambiguous};
}

/** Separate disconnected profiles before interpreting overall dimensions. */
export function inspectProfile(doc: CadDocument, geometry: CadEntity[], box: BBox, tol: number,
  holes: CircleEntity[], roundBlank: boolean) {
  const size = Math.max(box.maxX-box.minX,box.maxY-box.minY);
  const join = Math.max(tol,Math.min(0.00101/mmPerUnit(doc.settings.units),size*0.0001));
  const {graph,loose,unsupported,duplicates,ambiguous} = profileGraph(doc,geometry,box,tol,join);
  const boundary = [...graph];
  let contours = 0, outer = false, supported = false, steps = false;
  for (const first of boundary) {
    if (!graph.delete(first)) continue;
    const stack: Link[] = [first];
    contours++;
    let bounds: BBox | undefined, sides = 0, complex = false;
    while (stack.length) {
      const {a,b,arc} = stack.pop()!;
      const extent = arc ? bboxFromArc(arc) : bboxFromRect(a,b);
      bounds = bounds ? bboxUnion(bounds,extent) : extent;
      for (const v of [a,b]) for (const link of v.incident) if (graph.delete(link)) stack.push(link);
      if (!arc && Math.abs(a.x-b.x)<=join && Math.abs(a.x-box.minX)<=join) sides |= 1;
      else if (!arc && Math.abs(a.x-b.x)<=join && Math.abs(a.x-box.maxX)<=join) sides |= 2;
      else if (!arc && Math.abs(a.y-b.y)<=join && Math.abs(a.y-box.minY)<=join) sides |= 4;
      else if (!arc && Math.abs(a.y-b.y)<=join && Math.abs(a.y-box.maxY)<=join) sides |= 8;
      else complex = true;
    }
    if (!roundBlank && bounds && bounds.minX<=box.minX+join && bounds.maxX>=box.maxX-join &&
        bounds.minY<=box.minY+join && bounds.maxY>=box.maxY-join) {
      outer = true;
      supported = sides===15;
      steps = complex;
    }
  }
  const disconnected = !roundBlank && !outer && contours>0;
  const open = !roundBlank && !outer && loose.length>0;
  const multipleParts = disconnected && contours > 1 && !open;
  const details = (roundBlank || outer) && (loose.length>0 || unsupported.length>0);
  const unsafeDetail = (h: CircleEntity) => unsupported.some(b =>
    h.center.x+h.radius >= b.minX-tol && h.center.x-h.radius <= b.maxX+tol &&
    h.center.y+h.radius >= b.minY-tol && h.center.y-h.radius <= b.maxY+tol) ||
    loose.some(({a,b,arc}) => (arc ? closestPointOnArc(h.center,arc).dist : distPointToSegment(h.center,a,b)) <= h.radius+tol);
  const unverified = holes.length>0 && ((!roundBlank && !outer) || ambiguous ||
    (boundary.length+loose.length+unsupported.length)*holes.length>5_000_000 || holes.some(unsafeDetail));
  return {disconnected,multipleParts,open,unverified,duplicates,details,steps,supported,
    outside: !unverified && holes.some(h=>!containsHole(boundary,h,tol,roundBlank)),
    inner: contours-(outer ? 1 : 0)};
}
