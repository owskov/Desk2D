// XLINE and RAY (construction lines) have no ends. The SVG export draws them trimmed to its frame, like the screen and
// the PDF do to their window. A file meant for a cutter leaves them out: a construction line must never become a cut.

import { bboxUnion, emptyBBox, isBBoxValid, matBlockTransform, type BBox, type Point2D } from '@geom/index';
import {
  documentBBox,
  entityBBox,
  entityHasUnboundedDescendant,
  isEntityVisible,
  resolveDynamicInsertEntities,
  resolveEffectiveLayerStyle,
  transformEntityByMatrix,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { trFmt, type AppLanguage } from '@core/i18n';

/**
 * The part of an XLINE (or of a RAY, from its start point on) that lies inside the frame, or null when it misses the
 * frame or only touches a corner. Exact slab clipping, so large coordinates keep their precision.
 */
export function clipConstructionLine(origin: Point2D, dir: Point2D, isRay: boolean, frame: BBox): [Point2D, Point2D] | null {
  const len = Math.hypot(dir.x, dir.y);
  if (!(len > 0) || !Number.isFinite(len) || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null;
  const d = { x: dir.x / len, y: dir.y / len };
  let t0 = isRay ? 0 : -Infinity;
  let t1 = Infinity;
  for (const [o, v, lo, hi] of [
    [origin.x, d.x, frame.minX, frame.maxX],
    [origin.y, d.y, frame.minY, frame.maxY],
  ] as const) {
    if (Math.abs(v) < 1e-15) {
      if (o < lo || o > hi) return null;
      continue;
    }
    const a = (lo - o) / v;
    const b = (hi - o) / v;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  const span = Math.max(frame.maxX - frame.minX, frame.maxY - frame.minY);
  if (!(t1 - t0 > Math.max(1e-12, span * 1e-9))) return null;
  return [
    { x: origin.x + d.x * t0, y: origin.y + d.y * t0 },
    { x: origin.x + d.x * t1, y: origin.y + d.y * t1 },
  ];
}

/** Visible XLINE and RAY objects, also inside visible blocks and loaded XREFs (as the SVG export would draw them). */
export function countConstructionLines(doc: CadDocument): number {
  const walk = (ents: readonly CadEntity[], scope: CadDocument, depth: number): number => {
    if (depth > 8) return 0;
    let n = 0;
    for (const e of ents) {
      if (!isEntityVisible(e, scope)) continue;
      if (e.type === 'xline' || e.type === 'ray') n++;
      else if (e.type === 'insert') n += walk(resolveDynamicInsertEntities(e, scope), scope, depth + 1);
      else if (e.type === 'xref' && e.loaded) {
        const xdoc =
          e.layerOverrides && Object.keys(e.layerOverrides).length > 0
            ? { ...scope, layers: scope.layers.map((l) => resolveEffectiveLayerStyle(l, e.layerOverrides)) }
            : scope;
        n += walk(e.entities, xdoc, depth + 1);
      }
    }
    return n;
  };
  return walk(doc.entities, doc, 0);
}

/** Bounds of an object without its construction lines (an XLINE in a block would otherwise count by its start point). */
function finiteBBox(e: CadEntity, doc: CadDocument, depth: number): BBox {
  if (depth > 8 || e.type === 'xline' || e.type === 'ray') return emptyBBox();
  if (!entityHasUnboundedDescendant(e, doc)) return entityBBox(e, doc, depth, true);
  let children: readonly CadEntity[] = [];
  let scope = doc;
  if (e.type === 'insert') children = resolveDynamicInsertEntities(e, doc);
  else if (e.type === 'xref') {
    const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
    children = e.entities.map((c) => transformEntityByMatrix(c, m));
    if (e.layerOverrides && Object.keys(e.layerOverrides).length > 0) {
      scope = { ...doc, layers: doc.layers.map((l) => resolveEffectiveLayerStyle(l, e.layerOverrides)) };
    }
  }
  let bb = emptyBBox();
  for (const c of children) {
    if (!isEntityVisible(c, scope)) continue;
    const cb = finiteBBox(c, scope, depth + 1);
    if (isBBoxValid(cb)) bb = bboxUnion(bb, cb);
  }
  return bb;
}

/**
 * The drawing's extents for the SVG frame. Like `documentBBox`, which already leaves out the drawing's own XLINE and
 * RAY objects, but also the ones inside blocks and XREFs: those never make the frame larger.
 */
export function svgDrawingBBox(doc: CadDocument): BBox {
  if (!doc.entities.some((e) => (e.type === 'insert' || e.type === 'xref') && entityHasUnboundedDescendant(e, doc))) {
    return documentBBox(doc);
  }
  let bb = emptyBBox();
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    const eb = finiteBBox(e, doc, 0);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

/** Bounds of the start points of the drawing's own construction lines (for a drawing that has nothing else). */
export function constructionLineOrigins(doc: CadDocument): BBox | null {
  let bb: BBox | null = null;
  for (const e of doc.entities) {
    if ((e.type !== 'xline' && e.type !== 'ray') || !isEntityVisible(e, doc)) continue;
    const { x, y } = e.origin;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    bb = bb
      ? { minX: Math.min(bb.minX, x), minY: Math.min(bb.minY, y), maxX: Math.max(bb.maxX, x), maxY: Math.max(bb.maxY, y) }
      : { minX: x, minY: y, maxX: x, maxY: y };
  }
  return bb;
}

/** Export notice: the SVG draws its construction lines trimmed to the frame. */
export const svgConstructionLinesDrawnText = (n: number, lang: AppLanguage) =>
  n === 1
    ? trFmt('1 construction line (XLINE/RAY) is drawn trimmed to the SVG frame.', {}, lang)
    : trFmt('{v0} construction lines (XLINE/RAY) are drawn trimmed to the SVG frame.', { v0: n }, lang);

/** Export notice: a cutting file leaves construction lines out. */
export const svgConstructionLinesLeftOutText = (n: number, lang: AppLanguage) =>
  n === 1
    ? trFmt('1 construction line (XLINE/RAY) is left out of the cutting file, so it is never cut.', {}, lang)
    : trFmt('{v0} construction lines (XLINE/RAY) are left out of the cutting file, so they are never cut.', { v0: n }, lang);

/** The notice for an SVG export, or null when the drawing has no visible construction lines. */
export function svgConstructionLinesNotice(doc: CadDocument, cutFile: boolean, lang: AppLanguage): string | null {
  const n = countConstructionLines(doc);
  if (n === 0) return null;
  return cutFile ? svgConstructionLinesLeftOutText(n, lang) : svgConstructionLinesDrawnText(n, lang);
}
