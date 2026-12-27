/**
 * Pure helpers for the Power Edit & CAD Utilities preview group (`power_edit_tools`).
 * Kept free of UI/engine imports so they can be unit-tested and reused by the CLI, Ribbon and Properties.
 */
import { dist, sampleNurbsCurve, sampleSpline, type Point2D } from '@geom/index';
import { isEntityVisible, resolveEntityColor } from './colors';
import type { CadDocument, CadEntity, SplineEntity } from './types';

// ---------------------------------------------------------------------------
// SPLINEDIT: shape-preserving Fit <-> CV conversion
// ---------------------------------------------------------------------------

export interface SplineModeConversion {
  entity: SplineEntity;
  /** Largest distance between the old and the new curve (drawing units). */
  maxDeviation: number;
  /** Tolerance the conversion was held to (drawing units). */
  tolerance: number;
}

function splineSamples(e: Pick<SplineEntity, 'points' | 'closed' | 'mode' | 'degree' | 'knots' | 'weights'>, segs = 24): Point2D[] {
  if (e.mode === 'cv') return sampleNurbsCurve(e.points, e.degree ?? 3, e.knots, e.weights, e.closed, segs);
  return sampleSpline(e.points, e.closed, segs);
}

function distToPolyline(p: Point2D, poly: readonly Point2D[], from = 0, to = poly.length - 1): number {
  let best = Infinity;
  for (let i = Math.max(0, from); i + 1 < poly.length && i < to; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best) best = d;
  }
  if (poly.length === 1) best = dist(p, poly[0]);
  return best;
}

function cumulativeFractions(pts: readonly Point2D[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + dist(pts[i - 1], pts[i]));
  const total = out[out.length - 1] || 1;
  return out.map((v) => v / total);
}

/** One direction of the deviation: each point of `a` against the part of `b` at the same arc-length fraction. */
function directedDeviation(a: readonly Point2D[], b: readonly Point2D[]): number {
  if (b.length < 2) return a.reduce((m, p) => Math.max(m, b[0] ? dist(p, b[0]) : 0), 0);
  const fa = cumulativeFractions(a);
  const fb = cumulativeFractions(b);
  // Fixed window: corresponding points of two near-identical curves sit at nearly the same arc-length
  // fraction, so a constant search width keeps the check linear even on very long splines.
  const window = 24;
  let worst = 0;
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    while (j + 1 < fb.length && fb[j + 1] < fa[i]) j++;
    worst = Math.max(worst, distToPolyline(a[i], b, j - window, j + window + 1));
  }
  return worst;
}

/**
 * Symmetric max deviation between two sampled curves that run the same way (Hausdorff, windowed by arc length
 * so it stays O(n) on long splines). A mismatch outside the window can only over-estimate, i.e. refuse — never hide a change.
 */
export function curveDeviation(a: readonly Point2D[], b: readonly Point2D[]): number {
  return Math.max(directedDeviation(a, b), directedDeviation(b, a));
}

function bboxDiagonal(pts: readonly Point2D[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : 0;
}

/**
 * Exact conversion of a centripetal Catmull-Rom fit spline (Desk2D `mode: 'fit'`) into an
 * equivalent piecewise-cubic B-spline (Bezier spans joined by triple interior knots).
 */
function fitToCvPoints(points: readonly Point2D[], closed: boolean): { cvs: Point2D[]; knots: number[] } | null {
  const n = points.length;
  if (n < 3) return null;
  const getP = (idx: number): Point2D => {
    if (closed) return points[((idx % n) + n) % n];
    if (idx < 0) return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    if (idx >= n) return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    return points[idx];
  };
  const spans = closed ? n : n - 1;
  const cvs: Point2D[] = [];
  const sub = (a: Point2D, b: Point2D, s: number): Point2D => ({ x: (a.x - b.x) / s, y: (a.y - b.y) / s });
  for (let i = 0; i < spans; i++) {
    const p0 = getP(i - 1);
    const p1 = getP(i);
    const p2 = getP(i + 1);
    const p3 = getP(i + 2);
    const t1 = Math.sqrt(Math.max(dist(p0, p1), 1e-4));
    const t2 = t1 + Math.sqrt(Math.max(dist(p1, p2), 1e-4));
    const t3 = t2 + Math.sqrt(Math.max(dist(p2, p3), 1e-4));
    const t0 = 0;
    // Barry-Goldman derivatives at t1 and t2.
    const a = sub(p1, p0, t1 - t0);
    const b = sub(p2, p0, t2 - t0);
    const c = sub(p2, p1, t2 - t1);
    const m1 = { x: a.x - b.x + c.x, y: a.y - b.y + c.y };
    const d = sub(p3, p1, t3 - t1);
    const e = sub(p3, p2, t3 - t2);
    const m2 = { x: c.x - d.x + e.x, y: c.y - d.y + e.y };
    const h = (t2 - t1) / 3;
    if (i === 0) cvs.push({ ...p1 });
    cvs.push({ x: p1.x + m1.x * h, y: p1.y + m1.y * h });
    cvs.push({ x: p2.x - m2.x * h, y: p2.y - m2.y * h });
    cvs.push({ ...p2 });
  }
  const knots: number[] = [0, 0, 0, 0];
  for (let s = 1; s < spans; s++) knots.push(s, s, s);
  knots.push(spans, spans, spans, spans);
  return { cvs, knots };
}

function dedupeConsecutive(pts: readonly Point2D[], eps: number): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > eps) out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * Switch a spline between Fit points and Control vertices (CV) WITHOUT changing its shape.
 * - Fit -> CV is exact (Catmull-Rom spans are re-expressed as Bezier spans).
 * - CV -> Fit samples points on the curve, refining until the Catmull-Rom through them stays within tolerance.
 */
export function convertSplineMode(sp: SplineEntity, target: 'fit' | 'cv'): SplineModeConversion {
  const current = sp.mode === 'cv' ? 'cv' : 'fit';
  // Dense reference so polyline chord error never masquerades as a shape change.
  // 256 samples per span keeps the reference's own chord error (~r·(π/512)²/8 on a quarter arc) well below
  // the tolerance, so a real shape change (e.g. a rational arc approximated by fit points) cannot hide in it.
  const truth = splineSamples(sp, 256);
  // Purely relative (0.01 % of the curve size), so the promise in the UI holds for tiny curves too.
  const tolerance = bboxDiagonal(truth) * 1e-4; // no floor: the reported % is always deviation / size
  if (current === target) return { entity: sp, maxDeviation: 0, tolerance };

  if (target === 'cv') {
    const conv = fitToCvPoints(sp.points, sp.closed);
    const next: SplineEntity = conv
      ? { ...sp, mode: 'cv', degree: 3, points: conv.cvs, knots: conv.knots, weights: undefined }
      : { ...sp, mode: 'cv', degree: 1, knots: undefined, weights: undefined };
    // The cubic re-expression is exact by construction — only the degenerate fallback needs measuring.
    return { entity: next, maxDeviation: conv ? 0 : curveDeviation(truth, splineSamples(next, 256)), tolerance };
  }

  // CV -> Fit. Candidate fit points: curve samples at knot values first (exact for converted fit splines),
  // then 2, 4, 8 ... samples per span until the fit spline stays within tolerance.
  const eps = tolerance * 1e-3;
  let best: SplineEntity | null = null;
  let bestDev = Infinity;
  const spans = Math.max(1, sp.points.length - (sp.degree ?? 3));
  for (const per of [1, 2, 4, 8, 16, 32, 64, 128]) {
    if (per > 32 && spans * per > 20000) break;
    const raw = sampleNurbsCurve(sp.points, sp.degree ?? 3, sp.knots, sp.weights, sp.closed, Math.max(2, per));
    const picked = per === 1 ? raw.filter((_, i) => i % 2 === 0 || i === raw.length - 1) : raw;
    let fitPts = dedupeConsecutive(picked, eps);
    const isClosedLoop = sp.closed && fitPts.length > 2 && dist(fitPts[0], fitPts[fitPts.length - 1]) <= eps;
    if (isClosedLoop) fitPts = fitPts.slice(0, -1);
    if (fitPts.length < 2) continue;
    // At open ends the fit spline extrapolates its tangent. Try two extra points near
    // those ends before doubling the number of grips across the entire curve.
    const candidates = [fitPts];
    if (!sp.closed && per >= 2 && per <= 32 && fitPts.length === raw.length && truth.length > fitPts.length) {
      const endStep = 256 / per / 4;
      candidates.push([fitPts[0], truth[endStep], ...fitPts.slice(1, -1), truth[truth.length - 1 - endStep], fitPts[fitPts.length - 1]]);
    }
    for (const points of candidates) {
      const cand: SplineEntity = { ...sp, mode: 'fit', points, knots: undefined, weights: undefined };
      const candSegs = Math.max(8, Math.ceil((256 * Math.max(1, sp.points.length)) / points.length));
      const dev = curveDeviation(truth, splineSamples(cand, Math.min(256, candSegs)));
      if (dev < bestDev) {
        bestDev = dev;
        best = cand;
      }
      if (dev <= tolerance) break;
    }
    if (bestDev <= tolerance) break;
  }
  const entity = best ?? { ...sp, mode: 'fit', knots: undefined, weights: undefined };
  return { entity, maxDeviation: bestDev, tolerance };
}

// ---------------------------------------------------------------------------
// GOTOURL / Properties Hyperlink: one safe normalizer
// ---------------------------------------------------------------------------

const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Normalize a typed hyperlink. Adds `https://` only when NO scheme is present, and rejects
 * schemes that cannot be opened safely (javascript:, data:, about:, file: …).
 */
export function normalizeHyperlinkUrl(raw: string): { url: string | null; error?: string } {
  const text = raw.trim();
  if (!text) return { url: null };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  // "localhost:8080" / "example.com:443/x" look like schemes but are host:port.
  const looksHostPort = scheme && !SAFE_URL_SCHEMES.has(`${scheme[1].toLowerCase()}:`) && /^[a-z0-9.-]+:\d+(\/|$)/i.test(text);
  if (scheme && !looksHostPort) {
    const s = `${scheme[1].toLowerCase()}:`;
    if (!SAFE_URL_SCHEMES.has(s)) {
      return { url: null, error: `"${s}" links cannot be opened. Use an https://, http://, mailto: or tel: address.` };
    }
    // Phone numbers are written with spaces ("tel:+45 12 34 56 78"), mail links may carry a subject with spaces.
    if (s === 'tel:') return checkParsedUrl(`tel:${text.slice(4).replace(/\s+/g, '')}`);
    if (s === 'mailto:') return checkParsedUrl(text.replace(/\s/g, '%20'));
    return checkParsedUrl(text);
  }
  if (/\s/.test(text)) return { url: null, error: 'A web address cannot contain spaces.' };
  return checkParsedUrl(`https://${text}`);
}

/** The address must actually parse: a web link needs a host without spaces, mailto:/tel: need something after the colon. */
function checkParsedUrl(url: string): { url: string | null; error?: string } {
  const bad = { url: null, error: `"${url}" is not a complete address. Example: https://example.com` };
  if (/\s/.test(url)) return { url: null, error: 'A web address cannot contain spaces.' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return bad;
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (!parsed.hostname || !/^\/\//.test(url.slice(parsed.protocol.length))) return bad;
  } else if (url.slice(parsed.protocol.length).trim().length === 0) {
    return bad;
  }
  return { url };
}

// ---------------------------------------------------------------------------
// FLATTEN / PURE2D: count the Z values that are actually removed
// ---------------------------------------------------------------------------

/**
 * Everything FLATTEN removes, over the same scope it cleans (model objects + block definitions):
 * non-zero Z values, the objects carrying them (and how many of those live inside blocks), and
 * non-finite numbers (NaN/Infinity) that the flatten pass also repairs.
 */
export function countDocumentZ(doc: CadDocument): { zValues: number; objects: number; inBlocks: number; nonFinite: number } {
  const model = countZValues(doc.entities);
  let inBlocks = 0;
  let blockZ = 0;
  for (const b of Object.values(doc.blocks ?? {})) {
    const r = countZValues(b.entities);
    blockZ += r.zValues;
    inBlocks += r.objects;
  }
  let nonFinite = 0;
  const scan = (obj: unknown): void => {
    if (!obj || typeof obj !== 'object') return;
    for (const v of Object.values(obj as Record<string, unknown>)) {
      if (typeof v === 'number' && !Number.isFinite(v)) nonFinite++;
      else if (v && typeof v === 'object') scan(v);
    }
  };
  for (const e of doc.entities) scan(e);
  for (const b of Object.values(doc.blocks ?? {})) scan(b.entities);
  return { zValues: model.zValues + blockZ, objects: model.objects + inBlocks, inBlocks, nonFinite };
}

/** Count non-zero Z coordinates and the objects carrying them. */
export function countZValues(entities: readonly CadEntity[]): { zValues: number; objects: number } {
  let zValues = 0;
  let objects = 0;
  const scan = (obj: unknown): number => {
    if (!obj || typeof obj !== 'object') return 0;
    if (Array.isArray(obj)) {
      let s = 0;
      for (const item of obj) s += scan(item);
      return s;
    }
    const rec = obj as Record<string, unknown>;
    let s = 0;
    if (typeof rec.z === 'number' && Math.abs(rec.z) > 1e-9) s++;
    if (typeof rec.importedZ === 'number' && Math.abs(rec.importedZ) > 1e-9) s++;
    for (const v of Object.values(rec)) if (v && typeof v === 'object') s += scan(v);
    return s;
  };
  for (const e of entities) {
    const n = scan(e);
    zValues += n;
    if (n > 0) objects++;
  }
  return { zValues, objects };
}

// ---------------------------------------------------------------------------
// SELECTSIMILAR with explicit criteria
// ---------------------------------------------------------------------------

export interface SimilarCriteria {
  layer: boolean;
  color: boolean;
  size: boolean;
}

const r6 = (v: number) => Number(v.toPrecision(6));

/** A rounded size signature (radius, length, height, block name …) or null when size is meaningless. */
export function entitySizeKey(e: CadEntity): string | null {
  switch (e.type) {
    case 'circle':
      return `r${r6(e.radius)}`;
    case 'arc':
      return `r${r6(e.radius)}`;
    case 'line':
      return `l${r6(dist(e.p1, e.p2))}`;
    case 'ellipse':
      return `e${r6(e.rx)}:${r6(e.ry)}`;
    case 'text':
    case 'mtext':
      return `h${r6(e.height)}`;
    case 'insert':
      return `b${e.blockName}:${r6(e.scaleX)}:${r6(e.scaleY)}`;
    case 'polyline': {
      let len = 0;
      for (let i = 0; i + 1 < e.vertices.length; i++) len += dist(e.vertices[i], e.vertices[i + 1]);
      if (e.closed && e.vertices.length > 1) len += dist(e.vertices[e.vertices.length - 1], e.vertices[0]);
      return `p${e.vertices.length}:${r6(len)}`;
    }
    default:
      return null;
  }
}

export function selectSimilarByCriteria(doc: CadDocument, seedIds: ReadonlySet<string>, criteria: SimilarCriteria): Set<string> {
  const sig = (e: CadEntity) =>
    [
      e.type,
      criteria.layer ? e.layer.toLowerCase() : '',
      // Compare the colour actually drawn (BYLAYER resolved through the layer), not the raw setting.
      criteria.color ? resolveEntityColor(e, doc).toLowerCase() : '',
      criteria.size ? entitySizeKey(e) ?? '' : '',
    ].join('|');
  const wanted = new Set(doc.entities.filter((e) => seedIds.has(e.id)).map(sig));
  return new Set(doc.entities.filter((e) => isEntityVisible(e, doc) && wanted.has(sig(e))).map((e) => e.id));
}

export function describeSimilarCriteria(c: SimilarCriteria): string {
  return ['type', c.layer ? 'layer' : '', c.color ? 'color' : '', c.size ? 'size' : ''].filter(Boolean).join(' + ');
}

// ---------------------------------------------------------------------------
// SELLAYER helpers
// ---------------------------------------------------------------------------

/** Layers that hold visible objects, most populated first. */
export function layersWithVisibleObjects(doc: CadDocument): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const e of doc.entities) {
    if (!isEntityVisible(e, doc)) continue;
    counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
