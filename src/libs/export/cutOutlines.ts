import { createId, type CadDocument, type CadEntity, type HatchEntity } from '@core/index';
import type { Point2D } from '@geom/index';
import { sampledCircle } from './solidImport';

export type FillMode = 'fills' | 'outlines' | 'both';

// Old drawings can contain complete loops with no visible paint. Keep them
// in the drawing, but never offer, trace or replace them as cutting geometry.
export function isOutlineFill(e: CadEntity): e is HatchEntity {
  return e.type === 'hatch' && e.pattern === 'SOLID' && e.loops.length > 0 &&
    e.visible !== false && (e.solidOpacity ?? 1) > 0 && (e.transparency ?? 0) < 1;
}

export function hasUnstrokedFills(doc: CadDocument): boolean {
  if (!doc.entities.some(e => isOutlineFill(e) && !e.importedWithStroke)) return false;
  // Pure fill files need no edge index just to display the question.
  if (!doc.entities.some(e => e.type === 'circle' || e.type === 'line' || e.type === 'polyline')) return true;
  return !uncovered(doc).next().done;
}

// A separate stroke may start on a different vertex, or run the other way.
// Compare edges, not bounding boxes. Never drop the original stroke.
const pointKey = (p: Point2D) => Math.round(p.x * 1e7) + ',' + Math.round(p.y * 1e7);
const circleKey = (c: Point2D, r: number) => pointKey(c) + ':' + Math.round(r * 1e7);
function edgeKey(a: Point2D, b: Point2D) {
  const x = pointKey(a), y = pointKey(b);
  return x < y ? x + '/' + y : y + '/' + x;
}

export function missingOutlines(doc: CadDocument, selected?: ReadonlySet<string>): CadEntity[] {
  return Array.from(uncovered(doc, selected));
}

function* uncovered(doc: CadDocument, selected?: ReadonlySet<string>): Generator<CadEntity> {
  const edges = new Set<string>(), circles = new Set<string>();
  const blocked = new Set(doc.layers.filter(l => !l.visible || l.frozen || l.locked).map(l => l.name));
  for (const e of doc.entities) {
    if (e.type === 'circle') circles.add(circleKey(e.center, e.radius));
    if (e.type === 'line') edges.add(edgeKey(e.p1, e.p2));
    if (e.type === 'polyline') {
      const v = e.vertices;
      for (let i = 0; i < v.length - (e.closed ? 0 : 1); i++) {
        if (!v[i].bulge) edges.add(edgeKey(v[i], v[(i + 1) % v.length]));
      }
    }
  }
  for (const e of doc.entities) {
    // During import the original stroke is authoritative even for clipped curves.
    // In a drawing the user may since have deleted the stroke.
    if (!isOutlineFill(e) || (!selected && e.importedWithStroke)) continue;
    if (selected && (blocked.has(e.layer) || (selected.size && !selected.has(e.id)))) continue;
    for (const loop of e.loops) {
      if (loop.length < 3) continue;
      const base = { layer: e.layer, color: e.color, linetype: 'CONTINUOUS' as const, lineweight: -1, ltscale: 1, visible: e.visible };
      const circle = sampledCircle(loop, loop.length === 64 && doc.settings.units === 'mm' ? 0.0004 : 1e-8);
      if (circle) {
        const key = circleKey(circle.center, circle.radius);
        if (!circles.has(key)) {
          circles.add(key);
          yield { ...base, type: 'circle', id: createId(), ...circle, cutFromFill: true };
        }
        continue;
      }
      const keys = loop.map((p, i) => edgeKey(p, loop[(i + 1) % loop.length]));
      if (keys.every(k => !edges.has(k))) {
        yield { ...base, type: 'polyline', id: createId(), closed: true, vertices: loop.map(({ x, y }) => ({ x, y })) };
      } else {
        // Complete a partially stroked boundary without tracing any segment twice.
        for (const [i, key] of keys.entries()) {
          if (!edges.has(key)) yield { ...base, type: 'line', id: createId(), p1: { ...loop[i] }, p2: { ...loop[(i + 1) % loop.length] } };
        }
      }
      for (const key of keys) edges.add(key);
    }
  }
}

/** Pure conversion for a freshly imported file. Script and MCP imports keep their original paints. */
export function cutOutlines(doc: CadDocument, mode: FillMode): CadDocument {
  if (mode === 'fills') return doc;
  const added = missingOutlines(doc);
  const original = mode === 'both' ? doc.entities : doc.entities.filter(e => !isOutlineFill(e));
  return { ...doc, entities: original.concat(added) };
}
