/**
 * skitsemaal-eksport-01: "Show sketch dimensions as dimensions". A dimensional constraint made with DCHORIZ, DCVERT,
 * DCDISTANCE, DCRADIUS, DCDIAMETER, DCANGLE, DIMCONSTRAINT or Auto-Dim only shows as a badge on screen, so PDF, DXF
 * and DWG leave it out. This gives each one the associative dimension a sketch dimension (SKETCHDIM) has, built by
 * `buildSketchTargetDimension`, and links it with `dimensionId`: the rule keeps driving the shape, the dimension shows
 * and edits it, and every export writes it. No new dimension engine; rules no single dimension can show are counted.
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, DimensionEntity, ParametricConstraint } from '../core/types';
import { createId } from '../core/entityOps';
import { resolveDimensionCollisions } from '../core/v4BlockAndDataOps';
import { unexportedSketchDimensions } from '../core/compareDataQa';
import { trFmt, trUi, type AppLanguage } from '../core/i18n';
import { polylineSegmentArc, syncAssociativeDimensions } from './associative';
import { polylineSegmentEnd, polylineSegmentStart } from './bulgeSegment';
import { evalParamExpr, resolveParameters } from './expressions';
import {
  buildSketchTargetDimension,
  sketchAngleGeometry,
  sketchAngleReference,
  sketchEdgesMakeAngle,
  type SketchEdge,
  type SketchTarget as AllSketchTargets,
} from './sketchDimension';

/** Why a dimensional constraint cannot be shown as one dimension. */
export type SketchDimSkipReason = 'twoObjects' | 'absoluteAngle' | 'missing' | 'unsupported';

export interface SketchDimSkip {
  constraint: ParametricConstraint;
  reason: SketchDimSkipReason;
}

export interface SketchDimConversion {
  doc: CadDocument;
  /** Dimensions added, one per converted rule. */
  dimensionIds: string[];
  skipped: SketchDimSkip[];
}

const lineEdge = (e: Extract<CadEntity, { type: 'line' }>): SketchEdge => ({ entityId: e.id, i: 0, j: 1, p: e.p1, q: e.p2, polyline: false });

/** The straight polyline segment that starts at `start` (null when it is curved or does not exist). */
function polylineEdge(e: Extract<CadEntity, { type: 'polyline' }>, start: number): SketchEdge | null {
  if (start < 0 || start >= e.vertices.length || Math.abs(e.vertices[start].bulge ?? 0) > 1e-7) return null;
  const j = polylineSegmentEnd(e, start);
  return { entityId: e.id, i: start, j, p: e.vertices[start], q: e.vertices[j], polyline: true };
}

function constraintValue(doc: CadDocument, c: ParametricConstraint): number | null {
  if (typeof c.targetValue === 'number' && Number.isFinite(c.targetValue)) return c.targetValue;
  const n = Number(c.expression);
  if (c.expression !== undefined && c.expression.trim() !== '' && Number.isFinite(n)) return n;
  if (!c.expression) return null;
  const v = evalParamExpr(c.expression, resolveParameters(doc.parameters ?? []).values);
  return v !== null && Number.isFinite(v) ? v : null;
}

// The export helper adds missing annotations only. Explicit pairs already own an annotation.
type SketchTarget = Exclude<AllSketchTargets, { type: 'gap' | 'points' }>;

/** What one dimensional constraint measures as a sketch target, or why it cannot be one dimension. */
export function sketchTargetOfConstraint(doc: CadDocument, c: ParametricConstraint): SketchTarget | SketchDimSkipReason {
  const ents = c.entityIds.map((id) => doc.entities.find((e) => e.id === id));
  if (ents.length === 0 || ents.some((e) => !e)) return 'missing';
  const [e] = ents as CadEntity[];
  const pi = c.pointIndices;
  if (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist') {
    if (ents.length !== 1) return 'twoObjects';
    const orient = c.kind === 'distance' ? 'aligned' : c.kind === 'horizontalDist' ? 'horizontal' : 'vertical';
    if (e.type === 'line') {
      if (pi && !(pi.length === 2 && ((pi[0] === 0 && pi[1] === 1) || (pi[0] === 1 && pi[1] === 0)))) return 'unsupported';
      return { type: 'edge', edge: lineEdge(e), orient };
    }
    if (e.type === 'polyline') {
      const start = pi && pi.length === 2 ? polylineSegmentStart(e, pi[0], pi[1]) : e.vertices.length === 2 ? 0 : -1;
      const edge = start >= 0 ? polylineEdge(e, start) : null;
      if (!edge) return 'unsupported';
      // Keep the rule's own vertex order, as SKETCHDIM stores it.
      return { type: 'edge', edge: pi && pi[0] !== start ? { ...edge, i: edge.j, j: edge.i, p: edge.q, q: edge.p } : edge, orient };
    }
    return 'unsupported';
  }
  if (c.kind === 'radius' || c.kind === 'diameter') {
    if (ents.length !== 1) return 'twoObjects';
    if (e.type === 'circle' || e.type === 'arc') {
      return { type: 'round', radial: c.kind, round: { entityId: e.id, center: e.center, radius: e.radius, full: e.type === 'circle' } };
    }
    if (e.type === 'polyline' && pi && pi.length >= 1) {
      const start = polylineSegmentStart(e, pi[0], pi[1]);
      const arc = start >= 0 ? polylineSegmentArc(e, start) : null;
      if (!arc) return 'unsupported';
      return { type: 'round', radial: c.kind, round: { entityId: e.id, i: start, j: polylineSegmentEnd(e, start), center: arc.center, radius: arc.radius, full: false } };
    }
    return 'unsupported';
  }
  if (c.kind === 'angle') {
    // One object: its direction against the X axis, which no angle dimension between two edges can show.
    if (ents.length !== 2) return 'absoluteAngle';
    const edgeOf = (x: CadEntity, k: number): SketchEdge | null =>
      x.type === 'line' ? lineEdge(x) : x.type === 'polyline' ? polylineEdge(x, polylineSegmentStart(x, pi?.[k] ?? 0)) : null;
    const a = edgeOf(ents[0]!, 0);
    const b = edgeOf(ents[1]!, 1);
    if (!a || !b || !sketchEdgesMakeAngle(a, b)) return 'unsupported';
    const value = constraintValue(doc, c);
    const toward = (edge: SketchEdge, at: Point2D): 1 | -1 => {
      const mx = (edge.p.x + edge.q.x) / 2 - at.x;
      const my = (edge.p.y + edge.q.y) / 2 - at.y;
      return (edge.q.x - edge.p.x) * mx + (edge.q.y - edge.p.y) * my >= 0 ? 1 : -1;
    };
    const vertex = sketchAngleGeometry(a, b, [1, 1])?.vertex;
    if (!vertex) return 'unsupported';
    const first: [1 | -1, 1 | -1] = [toward(a, vertex), toward(b, vertex)];
    const all: Array<[1 | -1, 1 | -1]> = [first, [first[0], -first[1] as 1 | -1], [-first[0] as 1 | -1, first[1]], [-first[0] as 1 | -1, -first[1] as 1 | -1]];
    for (const signs of all) {
      const g = sketchAngleGeometry(a, b, signs);
      if (!g) continue;
      if (value !== null && Math.abs(g.value - value) > 1e-3) continue;
      // The dimension follows the rule's sector (associative.ts reads the offset); never show the other one.
      if (c.angleReference && sketchAngleReference(g, signs).offset !== c.angleReference.offset) continue;
      return { type: 'angle', a, b, signs };
    }
    return 'unsupported';
  }
  return 'unsupported';
}

interface Box { minX: number; minY: number; maxX: number; maxY: number }

function geometryBox(e: CadEntity): Box | null {
  if (e.type === 'line') return { minX: Math.min(e.p1.x, e.p2.x), minY: Math.min(e.p1.y, e.p2.y), maxX: Math.max(e.p1.x, e.p2.x), maxY: Math.max(e.p1.y, e.p2.y) };
  if (e.type === 'polyline' && e.vertices.length) {
    const xs = e.vertices.map((v) => v.x);
    const ys = e.vertices.map((v) => v.y);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  }
  if (e.type === 'circle' || e.type === 'arc') return { minX: e.center.x - e.radius, minY: e.center.y - e.radius, maxX: e.center.x + e.radius, maxY: e.center.y + e.radius };
  return null;
}

/**
 * The figure each object belongs to: objects of the converted rules (and the rules around them) whose extents touch.
 * Dimensions go outside their figure, so they never cross its lines.
 */
function figureBoxes(doc: CadDocument, ids: readonly string[], tol: number): Map<string, Box> {
  const linked = new Set(ids);
  for (const c of doc.constraints ?? []) if (c.entityIds.some((id) => linked.has(id))) c.entityIds.forEach((id) => linked.add(id));
  const items: Array<{ id: string; box: Box }> = [];
  for (const e of doc.entities) {
    if (!linked.has(e.id)) continue;
    const box = geometryBox(e);
    if (box) items.push({ id: e.id, box });
  }
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const touch = (a: Box, b: Box) => a.minX <= b.maxX + tol && b.minX <= a.maxX + tol && a.minY <= b.maxY + tol && b.minY <= a.maxY + tol;
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (touch(items[i].box, items[j].box)) parent[find(i)] = find(j);
  const union = new Map<number, Box>();
  items.forEach((it, i) => {
    const r = find(i);
    const u = union.get(r);
    union.set(r, u ? { minX: Math.min(u.minX, it.box.minX), minY: Math.min(u.minY, it.box.minY), maxX: Math.max(u.maxX, it.box.maxX), maxY: Math.max(u.maxY, it.box.maxY) } : { ...it.box });
  });
  const out = new Map<string, Box>();
  items.forEach((it, i) => out.set(it.id, union.get(find(i))!));
  return out;
}

/** Where each new dimension goes: outside its figure, one row further out when an earlier one already uses the row. */
function placer(doc: CadDocument, boxes: Map<string, Box>) {
  const style = doc.dimStyle;
  const step = Math.max((style.textHeight || 2.5) * (style.scale > 0 ? style.scale : 1) * 3, 1e-6);
  // Per figure and side: the spans already used on each row.
  const rows = new Map<string, Array<Array<[number, number]>>>();
  const row = (key: string, lo: number, hi: number): number => {
    const list = rows.get(key) ?? [];
    rows.set(key, list);
    for (let k = 0; ; k++) {
      const used = (list[k] ??= []);
      if (!used.some(([a, b]) => lo < b + step * 0.5 && a < hi + step * 0.5)) {
        used.push([lo, hi]);
        return k;
      }
    }
  };
  return (t: SketchTarget): Point2D => {
    const id = t.type === 'edge' ? t.edge.entityId : t.type === 'round' ? t.round.entityId : t.a.entityId;
    const box = boxes.get(id) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    const figKey = `${box.minX},${box.minY},${box.maxX},${box.maxY}`;
    if (t.type === 'edge') {
      const { p, q } = t.edge;
      const mx = (p.x + q.x) / 2;
      const my = (p.y + q.y) / 2;
      if (t.orient === 'horizontal') {
        const above = my >= cy;
        const k = row(`${figKey}:${above ? 'T' : 'B'}`, Math.min(p.x, q.x), Math.max(p.x, q.x));
        return { x: mx, y: above ? box.maxY + step * (k + 1) : box.minY - step * (k + 1) };
      }
      if (t.orient === 'vertical') {
        const right = mx > cx;
        const k = row(`${figKey}:${right ? 'R' : 'L'}`, Math.min(p.y, q.y), Math.max(p.y, q.y));
        return { x: right ? box.maxX + step * (k + 1) : box.minX - step * (k + 1), y: my };
      }
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      let nx = -(q.y - p.y) / len;
      let ny = (q.x - p.x) / len;
      if (nx * (mx - cx) + ny * (my - cy) < 0 || (Math.abs(mx - cx) + Math.abs(my - cy) < 1e-9 && ny < 0)) { nx = -nx; ny = -ny; }
      return { x: mx + nx * step, y: my + ny * step };
    }
    if (t.type === 'round') {
      const { center, radius } = t.round;
      let dx = center.x - cx;
      let dy = center.y - cy;
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) { dx = Math.SQRT1_2; dy = Math.SQRT1_2; } else { dx /= l; dy /= l; }
      // A hole inside its plate: the value goes up and right over the hole, clear of the edges dimensioned outside.
      if (l >= 1e-9 && t.round.full) { dx = Math.SQRT1_2; dy = Math.SQRT1_2; }
      const r = radius + step;
      return { x: center.x + dx * r, y: center.y + dy * r };
    }
    const g = sketchAngleGeometry(t.a, t.b, t.signs)!;
    const bx = g.ray1.x + g.ray2.x;
    const by = g.ray1.y + g.ray2.y;
    const bl = Math.hypot(bx, by) || 1;
    const shorter = Math.min(Math.hypot(t.a.q.x - t.a.p.x, t.a.q.y - t.a.p.y), Math.hypot(t.b.q.x - t.b.p.x, t.b.q.y - t.b.p.y));
    const r = Math.max(step * 2, shorter * 0.6);
    return { x: g.vertex.x + (bx / bl) * r, y: g.vertex.y + (by / bl) * r };
  };
}

/**
 * Show every on-screen sketch dimension as a drawing dimension: one associative dimension per rule, linked to the
 * rule (`dimensionId`), placed outside the figure and spaced so no two values lie on top of each other. The geometry
 * and the rules do not change. One document change, so one Undo step undoes it all.
 */
export function convertSketchDimsToDimensions(doc: CadDocument): SketchDimConversion {
  const lost = unexportedSketchDimensions(doc);
  if (lost.length === 0) return { doc, dimensionIds: [], skipped: [] };
  const targets: Array<{ c: ParametricConstraint; t: SketchTarget }> = [];
  const skipped: SketchDimSkip[] = [];
  for (const c of lost) {
    const t = sketchTargetOfConstraint(doc, c);
    if (typeof t === 'string') skipped.push({ constraint: c, reason: t });
    else targets.push({ c, t });
  }
  if (targets.length === 0) return { doc, dimensionIds: [], skipped };
  const ids = targets.map(({ t }) => (t.type === 'edge' ? t.edge.entityId : t.type === 'round' ? t.round.entityId : t.a.entityId));
  const style = doc.dimStyle;
  const place = placer(doc, figureBoxes(doc, ids, Math.max((style.textHeight || 2.5) * 0.01, 1e-9)));
  const dims: DimensionEntity[] = [];
  const links = new Map<string, string>();
  for (const { c, t } of targets) {
    const dim = buildSketchTargetDimension(doc, t, place(t), createId());
    if (!dim) {
      skipped.push({ constraint: c, reason: 'unsupported' });
      continue;
    }
    dims.push(dim);
    links.set(c.id, dim.id);
  }
  if (dims.length === 0) return { doc, dimensionIds: [], skipped };
  let next: CadDocument = {
    ...doc,
    entities: [...doc.entities, ...dims],
    constraints: (doc.constraints ?? []).map((c) => (links.has(c.id) ? { ...c, dimensionId: links.get(c.id)! } : c)),
  };
  next = syncAssociativeDimensions(next);
  // Only the new dimensions move; dimensions already in the drawing stay where the user put them.
  const added = new Set(dims.map((d) => d.id));
  next = resolveDimensionCollisions(next, undefined, (d) => added.has(d.id)).doc;
  return { doc: next, dimensionIds: dims.map((d) => d.id), skipped };
}

const reasonText: Record<SketchDimSkipReason, string> = {
  twoObjects: 'between two objects',
  absoluteAngle: 'angle of one object to the X axis',
  missing: 'its object is missing',
  unsupported: 'no single dimension can show it',
};

/** The history line after the conversion, in `lang` (English by default). */
export function sketchDimConversionMessage(res: Pick<SketchDimConversion, 'dimensionIds' | 'skipped'>, lang: AppLanguage = 'en'): string {
  const n = res.dimensionIds.length;
  const done = n === 0 ? '' : n === 1
    ? trUi('Showed 1 sketch dimension as a drawing dimension. It still drives the shape. Ctrl+Z undoes.', lang)
    : trFmt('Showed {count} sketch dimensions as drawing dimensions. They still drive the shape. Ctrl+Z undoes.', { count: n }, lang);
  return [done, sketchDimSkipNote(res.skipped, lang)].filter(Boolean).join(' ');
}

/** How many on-screen sketch dimensions the button would convert and how many it cannot (shown before the click). */
export function planSketchDimConversion(doc: CadDocument): { convertible: number; skipped: SketchDimSkip[] } {
  let convertible = 0;
  const skipped: SketchDimSkip[] = [];
  for (const c of unexportedSketchDimensions(doc)) {
    const t = sketchTargetOfConstraint(doc, c);
    if (typeof t === 'string') skipped.push({ constraint: c, reason: t });
    else convertible++;
  }
  return { convertible, skipped };
}

/** The note on rules the button cannot convert, in `lang`; empty when there are none. */
export function sketchDimSkipNote(skipped: readonly SketchDimSkip[], lang: AppLanguage = 'en'): string {
  if (!skipped.length) return '';
  const why = [...new Set(skipped.map((s) => s.reason))].map((r) => trUi(reasonText[r], lang)).join('; ');
  return skipped.length === 1
    ? trFmt('1 cannot be shown as one dimension ({why}) and stays on screen only.', { why }, lang)
    : trFmt('{count} cannot be shown as one dimension ({why}) and stay on screen only.', { count: skipped.length, why }, lang);
}
