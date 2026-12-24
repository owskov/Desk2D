/**
 * BOLTHOLES (Annotate): center marks and/or a pitch circle for a pattern of holes in one step.
 *
 * Select several circles (before the command, or in its pick step), check the live preview, choose
 * Center marks, Pitch circle or Both, and apply. Everything lands on the CENTER layer with the CENTER
 * linetype, so it is annotation and never a cutting edge, and the whole result is one undo step.
 *
 * The pitch circle is only offered when the hole centers are verifiably on one circle. A single centre
 * at the middle of the others (a centre bore, or the part's outline) is left out of that check. It never
 * guesses: holes off the circle, a straight row or too few holes give a clear message instead.
 */
import {
  createCenterMark,
  createId,
  isEntityVisible,
  pickBestEntity,
  resolveInsertEntities,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type LineEntity,
} from '@core/index';
import { danishBoltHolesText } from '@core/boltHolesDisplay';
import type { Point2D } from '@geom/index';
import { createVerbFirstPickState } from './annotatePlacement';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const BOLTHOLES_CMD = 'BOLTHOLES';

export type BoltHoleMode = 'both' | 'marks' | 'circle';

/** A hole centre. Concentric circles (counterbore, bore + outline) share one centre. */
export interface HoleCenter {
  center: Point2D;
  /** Smallest radius at this centre: the center mark is sized to the hole itself. */
  radius: number;
  /** Largest radius at this centre. */
  outerRadius: number;
  /** Circles at this centre (2 for a counterbore). */
  count: number;
}

export interface PitchCircleFit {
  center: Point2D;
  radius: number;
  /** Centres on the pitch circle. */
  holes: HoleCenter[];
  /** Centre left out because it is the middle of the pattern (centre bore or outline). */
  middle?: HoleCenter;
  /** Largest distance of a hole centre from the circle. */
  deviation: number;
  tolerance: number;
  /** Equal angular spacing in degrees, when the holes are evenly spaced. */
  spacingDeg?: number;
}

export type PitchCircleResult =
  | { ok: true; fit: PitchCircleFit }
  /** middle: the bore or outline in the middle, when it is known although one hole is off the circle. */
  | { ok: false; reason: string; reasonDa: string; middle?: HoleCenter };

const fmt = (v: number) => {
  const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};
const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

/** Least-squares circle through points (Kåsa), exact for three points. Null for a straight row. */
function fitCircle(points: readonly Point2D[]): { center: Point2D; radius: number } | null {
  const n = points.length;
  if (n < 3) return null;
  // Work relative to the centroid for numerical stability.
  let mx = 0, my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of points) {
    const u = p.x - mx, v = p.y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  const scale = Math.max(suu, svv);
  if (!(scale > 0) || Math.abs(det) <= scale * scale * 1e-12) return null;
  const a = 0.5 * (suuu + suvv), b = 0.5 * (svvv + svuu);
  const uc = (a * svv - b * suv) / det;
  const vc = (b * suu - a * suv) / det;
  const center = { x: uc + mx, y: vc + my };
  let r = 0;
  for (const p of points) r += dist(p, center);
  return { center, radius: r / n };
}

/** Allowed distance of a hole centre from the pitch circle: 0.1 % of its radius. */
export function pitchTolerance(radius: number): number {
  return Math.max(radius * 1e-3, 1e-9);
}

function evaluateFit(holes: readonly HoleCenter[]) {
  const c = fitCircle(holes.map((h) => h.center));
  if (!c) return null;
  let worst = 0, worstHole = holes[0];
  for (const h of holes) {
    const d = Math.abs(dist(h.center, c.center) - c.radius);
    if (d > worst) { worst = d; worstHole = h; }
  }
  return { ...c, deviation: worst, worstHole, tolerance: pitchTolerance(c.radius) };
}

/** Three holes always lie on some circle: only accept them when they are the same size. */
function trustworthy(holes: readonly HoleCenter[]) {
  if (holes.length >= 4) return true;
  const r = holes[0].radius;
  return holes.every((h) => Math.abs(h.radius - r) <= Math.max(r * 1e-6, 1e-9));
}

function spacing(holes: readonly HoleCenter[], center: Point2D): number | undefined {
  const angles = holes.map((h) => Math.atan2(h.center.y - center.y, h.center.x - center.x)).sort((a, b) => a - b);
  const n = angles.length;
  const step = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) {
    const gap = i + 1 < n ? angles[i + 1] - angles[i] : angles[0] + 2 * Math.PI - angles[i];
    if (Math.abs(gap - step) > 1e-4) return undefined;
  }
  return 360 / n;
}

function finish(holes: HoleCenter[], fit: NonNullable<ReturnType<typeof evaluateFit>>, middle?: HoleCenter): Extract<PitchCircleResult, { ok: true }> {
  return {
    ok: true,
    fit: {
      center: fit.center, radius: fit.radius, holes, middle, deviation: fit.deviation, tolerance: fit.tolerance,
      spacingDeg: spacing(holes, fit.center),
    },
  };
}

// One English sentence per reason; the Danish comes from the same table the history uses.
function noPitch(reason: string, middle?: HoleCenter): PitchCircleResult {
  return { ok: false, reason, reasonDa: danishBoltHolesText(reason) ?? reason, ...(middle ? { middle } : {}) };
}

/** The pitch circle through these centres (leaving out one centre in the middle), or null when there is no single one. */
function fitPattern(centers: readonly HoleCenter[]): Extract<PitchCircleResult, { ok: true }> | 'ambiguous' | null {
  if (centers.length < 3) return null;
  const all = evaluateFit(centers);
  if (all && all.deviation <= all.tolerance && trustworthy(centers)) return finish([...centers], all);
  // One centre in the middle of the others (centre bore, flange outline) is not part of the pattern.
  const middles: { holes: HoleCenter[]; fit: NonNullable<ReturnType<typeof evaluateFit>>; middle: HoleCenter }[] = [];
  if (centers.length >= 4) {
    for (const middle of centers) {
      const rest = centers.filter((c) => c !== middle);
      const fit = evaluateFit(rest);
      if (fit && fit.deviation <= fit.tolerance && trustworthy(rest) && dist(middle.center, fit.center) <= fit.tolerance) {
        middles.push({ holes: rest, fit, middle });
      }
    }
  }
  if (middles.length === 1) return finish(middles[0].holes, middles[0].fit, middles[0].middle);
  return middles.length > 1 ? 'ambiguous' : null;
}

/** Circle through three points, or null when they are on a line. */
function circumcircle(a: Point2D, b: Point2D, c: Point2D): { center: Point2D; radius: number } | null {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
  const d = 2 * (bx * cy - by * cx);
  const scale = Math.max(bx * bx + by * by, cx * cx + cy * cy);
  if (!(scale > 0) || Math.abs(d) <= scale * 1e-9) return null;
  const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (cy * b2 - by * c2) / d, uy = (bx * c2 - cx * b2) / d;
  return { center: { x: a.x + ux, y: a.y + uy }, radius: Math.hypot(ux, uy) };
}

/** The holes go round the centre: no gap between neighbours of half a turn or more. Three nearly collinear
 * centres (two flange centres and a hole) give a huge circle that only grazes the holes; this rules it out. */
function surrounds(holes: readonly HoleCenter[], center: Point2D) {
  const angles = holes.map((h) => Math.atan2(h.center.y - center.y, h.center.x - center.x)).sort((a, b) => a - b);
  return angles.every((a, i) => (i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI) - a < Math.PI - 1e-9);
}

/**
 * The separate bolt patterns the holes form, two or more (two flanges, or two rings of holes around one centre),
 * each with at least 4 holes or 3 of one size and at most one circle in its middle; null when the holes do not
 * split into patterns that way. Every selected centre belongs to exactly one pattern, so nothing is guessed.
 */
export function findBoltPatterns(centers: readonly HoleCenter[]): PitchCircleFit[] | null {
  if (centers.length < 6 || centers.length > 48) return null;
  let rest = [...centers];
  const fits: PitchCircleFit[] = [];
  while (rest.length) {
    let best: HoleCenter[] | null = null;
    let bestOff = Infinity, bestRadius = Infinity;
    for (let i = 0; i < rest.length; i++) {
      for (let j = i + 1; j < rest.length; j++) {
        for (let k = j + 1; k < rest.length; k++) {
          const c = circumcircle(rest[i].center, rest[j].center, rest[k].center);
          if (!c) continue;
          const tol = pitchTolerance(c.radius);
          const on = rest.filter((h) => Math.abs(dist(h.center, c.center) - c.radius) <= tol);
          const size = best?.length ?? 2;
          if (on.length < size || !trustworthy(on) || !surrounds(on, c.center)) continue;
          // Of two circles through as many centres, the one the holes fit best is the pattern; the other is chance.
          // When they fit equally well (three holes always fit), the smaller one is: a circle through holes of two
          // flanges spans both.
          const off = Math.round((Math.max(...on.map((h) => Math.abs(dist(h.center, c.center) - c.radius))) / tol) * 1000) / 1000;
          if (on.length > size || off < bestOff || (off === bestOff && c.radius < bestRadius)) {
            best = on; bestOff = off; bestRadius = c.radius;
          }
        }
      }
    }
    if (!best) return null;
    const fit = evaluateFit(best);
    if (!fit || fit.deviation > fit.tolerance) return null;
    const taken = new Set(best);
    const middle = rest.find((h) => !taken.has(h) && dist(h.center, fit.center) <= fit.tolerance);
    if (middle) taken.add(middle);
    rest = rest.filter((h) => !taken.has(h));
    fits.push(finish(best, fit, middle).fit);
  }
  return fits.length >= 2 ? fits : null;
}

/** How many separate bolt patterns the holes form (see findBoltPatterns), or 0. */
export function countPatterns(centers: readonly HoleCenter[]): number {
  return findBoltPatterns(centers)?.length ?? 0;
}

/** The circles in the middle of the patterns (bore, outline), also when one hole is off the circle (User Test r3). */
function patternMiddles(fits: readonly PitchCircleFit[], pitch: PitchCircleResult): HoleCenter[] {
  if (fits.length) return fits.flatMap((f) => (f.middle ? [f.middle] : []));
  return !pitch.ok && pitch.middle ? [pitch.middle] : [];
}

/** The pitch circles to draw: the one through all holes, or one per pattern when the selection holds several. */
export function boltPatternFits(centers: readonly HoleCenter[], pitch: PitchCircleResult): PitchCircleFit[] {
  if (pitch.ok) return [pitch.fit];
  return findBoltPatterns(centers) ?? [];
}

/** Find the pitch circle through the hole centres, or say exactly why there is none. */
export function findPitchCircle(centers: readonly HoleCenter[]): PitchCircleResult {
  if (centers.length < 3) {
    return noPitch(`A pitch circle needs at least 3 holes (${centers.length} selected).`);
  }
  const found = fitPattern(centers);
  const several = found && found !== 'ambiguous' ? 0 : countPatterns(centers);
  if (several) {
    return noPitch(`The holes form ${several} bolt patterns. Select the holes of one pattern at a time.`);
  }
  if (found === 'ambiguous') {
    return noPitch('The holes fit more than one pitch circle. Select only the holes of one pattern.');
  }
  if (found) return found;
  const all = evaluateFit(centers);
  if (!all) {
    return noPitch('The hole centers lie on a straight line, so there is no pitch circle.');
  }
  if (all.deviation <= all.tolerance) {
    return noPitch('Three holes of different sizes do not define a bolt circle. Select at least 4 holes, or 3 of the same size.');
  }
  // Name the one hole whose removal leaves a valid pitch circle, so "click it to leave it out" really works
  // (User Test r2: the largest least-squares residual can point at the center bore instead). Only a hint: no
  // pitch circle is drawn until the user leaves the hole out. Without a single such hole, the largest residual.
  let off = all.worstHole, deviation = all.deviation, tolerance = all.tolerance;
  let middle: HoleCenter | undefined;
  if (centers.length >= 4 && centers.length <= 64) {
    const fixes: { hole: HoleCenter; fit: PitchCircleFit }[] = [];
    for (const hole of centers) {
      const rest = fitPattern(centers.filter((c) => c !== hole));
      if (rest && rest !== 'ambiguous') fixes.push({ hole, fit: rest.fit });
    }
    if (fixes.length === 1) {
      const { hole, fit } = fixes[0];
      off = hole;
      deviation = Math.abs(dist(hole.center, fit.center) - fit.radius);
      tolerance = fit.tolerance;
      middle = fit.middle;
    }
  }
  return noPitch(`The holes are not on one circle: the hole at (${fmt(off.center.x)}, ${fmt(off.center.y)}) is ${fmt(deviation)} off ` +
    `(tolerance ${fmt(tolerance)}). Click it to leave it out, or choose Center marks.`, middle);
}

/** A pitch circle drawn earlier (CENTER layer or linetype) is annotation, never a hole (User Test r1 bank-f-060). */
const isCenterAnnotation = (e: Pick<CadEntity, 'layer' | 'linetype'>) => e.layer === 'CENTER' || e.linetype === 'CENTER';

/** Circles in the given ids: plain circles plus the circles inside selected blocks, in world coordinates. */
export function collectHoleCircles(doc: CadDocument, ids: Iterable<string>): { circles: CircleEntity[]; ignored: number } {
  const want = new Set(ids);
  const circles: CircleEntity[] = [];
  let ignored = 0;
  for (const e of doc.entities) {
    if (!want.has(e.id) || !isEntityVisible(e, doc)) continue;
    // Pitch circles and centerlines drawn before are annotation: neither a hole nor worth a note (User Test r2).
    if (e.type !== 'insert' && isCenterAnnotation(e)) continue;
    if (e.type === 'circle') circles.push(e);
    else if (e.type === 'insert') {
      const inner = resolveInsertEntities(e, doc).filter((c): c is CircleEntity => c.type === 'circle' && !isCenterAnnotation(c));
      if (inner.length) circles.push(...inner);
      else ignored++;
    } else ignored++;
  }
  return { circles, ignored };
}

/** One centre per position: concentric circles (counterbore, bore + outline) count once. */
export function holeCenters(circles: readonly CircleEntity[]): HoleCenter[] {
  const size = circles.reduce((m, c) => Math.max(m, Math.abs(c.center.x), Math.abs(c.center.y), c.radius), 0);
  const tol = Math.max(size * 1e-9, 1e-12);
  const out: HoleCenter[] = [];
  for (const c of circles) {
    if (!(c.radius > 0)) continue;
    const same = out.find((h) => dist(h.center, c.center) <= tol);
    if (same) {
      same.radius = Math.min(same.radius, c.radius);
      same.outerRadius = Math.max(same.outerRadius, c.radius);
      same.count++;
    } else out.push({ center: { ...c.center }, radius: c.radius, outerRadius: c.radius, count: 1 });
  }
  return out;
}

const near = (a: Point2D, b: Point2D, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

/** Is p on the segment a–b, within tol? */
function onSegment(p: Point2D, a: Point2D, b: Point2D, tol: number): boolean {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) return near(p, a, tol);
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  const len = Math.sqrt(len2);
  if (t * len < -tol || (t - 1) * len > tol) return false;
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len <= tol;
}

/** How far a radial centerline reaches from the hole centre: half a hole radius past the edge, as on a technical drawing. */
const RADIAL_EXT = 1.5;
/** The main centerlines reach this much past the pattern (or the outline around it). */
const AXIS_EXT = 1.08;

function centerLine(p1: Point2D, p2: Point2D, layer: string): LineEntity {
  return { id: createId(), type: 'line', layer, color: 'BYLAYER', linetype: 'CENTER', lineweight: -1, ltscale: 1, p1, p2 };
}

/**
 * Centerlines for a bolt pattern on a valid pitch circle, as on a technical drawing: one radial centerline
 * through each hole (along the ray from the pitch circle's centre, a little past the hole), and a horizontal
 * and a vertical main centerline through the centre, past the pattern and any outline around it. The pitch
 * circle itself is the cross line of each hole, so no hole gets its own horizontal/vertical cross.
 */
export function radialCenterlines(fit: PitchCircleFit, layer: string): { axes: LineEntity[]; radials: { hole: HoleCenter; line: LineEntity }[] } {
  const { center: c, radius: r } = fit;
  let reach = 0;
  for (const h of fit.holes) reach = Math.max(reach, r + h.outerRadius * RADIAL_EXT);
  const outline = Math.max(r + Math.max(...fit.holes.map((h) => h.outerRadius)), fit.middle?.outerRadius ?? 0);
  const half = Math.max(outline * AXIS_EXT, reach * 1.02);
  const axes = [
    centerLine({ x: c.x - half, y: c.y }, { x: c.x + half, y: c.y }, layer),
    centerLine({ x: c.x, y: c.y - half }, { x: c.x, y: c.y + half }, layer),
  ];
  const radials = fit.holes.map((hole) => {
    const dx = hole.center.x - c.x, dy = hole.center.y - c.y;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    const ext = hole.outerRadius * RADIAL_EXT;
    const inner = Math.max(r - ext, 0), outer = r + ext;
    return { hole, line: centerLine({ x: c.x + ux * inner, y: c.y + uy * inner }, { x: c.x + ux * outer, y: c.y + uy * outer }, layer) };
  });
  return { axes, radials };
}

function centerLayerProblem(doc: CadDocument): string | null {
  const layer = doc.layers.find((l) => l.name === 'CENTER');
  if (!layer) return null;
  if (layer.locked || !layer.visible || layer.frozen || layer.printable === false) {
    return 'The CENTER layer is locked, hidden, frozen or not printing. Fix it in the Layers panel first.';
  }
  return null;
}

/** Both with a valid pitch circle: radial centerlines and main centerlines instead of a cross on each hole. */
export const isRadialLayout = (mode: BoltHoleMode, fits: readonly PitchCircleFit[]) => mode === 'both' && fits.length > 0;

/** The entities BOLTHOLES adds, skipping centerlines and circles that are already in the drawing. */
export function planBoltHoles(doc: CadDocument, centers: readonly HoleCenter[], mode: BoltHoleMode, fits: readonly PitchCircleFit[]) {
  // createCenterMark puts marks on CENTER when the layer exists: plan against a document that has it.
  const hasCenter = doc.layers.some((l) => l.name === 'CENTER');
  const planDoc: CadDocument = hasCenter ? doc : {
    ...doc,
    layers: [...doc.layers, {
      name: 'CENTER', color: '#f87171', linetype: 'CENTER', lineweight: 0.18,
      visible: true, frozen: false, locked: false, printable: true, description: 'Centerlines & Axes',
    }],
  };
  // Centerlines already in the drawing, and the ones planned so far: a new line that lies on one of them is
  // not added again (a second run, or a hole on a main centerline).
  const covering: LineEntity[] = doc.entities.filter((e): e is LineEntity => e.type === 'line' && (e.linetype === 'CENTER' || e.layer === 'CENTER'));
  const covered = (p1: Point2D, p2: Point2D, tol: number) => covering.some((e) => onSegment(p1, e.p1, e.p2, tol) && onSegment(p2, e.p1, e.p2, tol));
  const entities: CadEntity[] = [];
  let marks = 0, axes = 0;
  const markedCenters: HoleCenter[] = [];
  if (isRadialLayout(mode, fits)) {
    const tol = Math.max(...fits.map((f) => f.tolerance));
    const layouts = fits.map((f) => radialCenterlines(f, 'CENTER'));
    // Longest main centerlines first, so two rings around one centre share one pair of lines.
    const allAxes = layouts.flatMap((l) => l.axes).sort((a, b) => dist(b.p1, b.p2) - dist(a.p1, a.p2));
    for (const axis of allAxes) {
      if (covered(axis.p1, axis.p2, tol)) continue;
      covering.push(axis);
      entities.push(axis);
      axes++;
    }
    const fresh = new Set<LineEntity>(entities as LineEntity[]);
    for (const { line } of layouts.flatMap((l) => l.radials)) {
      const by = covering.find((e) => onSegment(line.p1, e.p1, e.p2, tol) && onSegment(line.p2, e.p1, e.p2, tol));
      if (by) {
        // On a main centerline: that line is its centerline. It counts when that line is new.
        if (fresh.has(by)) marks++;
        continue;
      }
      covering.push(line);
      entities.push(line);
      marks++;
    }
  } else if (mode !== 'circle') {
    for (const h of centers) {
      const fake: CircleEntity = {
        id: '', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
        center: h.center, radius: h.radius,
      };
      const lines = createCenterMark(fake, planDoc);
      const tol = h.radius * 1e-6;
      const fresh = lines.filter((l) => !covered(l.p1, l.p2, tol));
      if (fresh.length) { marks++; markedCenters.push(h); }
      covering.push(...fresh);
      entities.push(...fresh);
    }
  }
  const circles: CircleEntity[] = [];
  const circleFits: PitchCircleFit[] = [];
  if (mode !== 'marks') {
    for (const fit of fits) {
      const { center, radius } = fit;
      const tol = fit.tolerance;
      const exists = doc.entities.some((e) => e.type === 'circle' && near(e.center, center, tol) && Math.abs(e.radius - radius) <= tol);
      if (exists) continue;
      const layer = planDoc.layers.some((l) => l.name === 'CENTER') ? 'CENTER' : doc.currentLayer;
      const circle: CircleEntity = {
        id: createId(), type: 'circle', layer, color: 'BYLAYER', linetype: 'CENTER', lineweight: -1, ltscale: 1,
        center: { ...center }, radius,
      };
      circles.push(circle);
      circleFits.push(fit);
      entities.push(circle);
    }
  }
  return { entities, marks, markedCenters, axes, circles, circleFits, radial: isRadialLayout(mode, fits), layers: hasCenter ? null : planDoc.layers };
}

// The user's last choice in this session (not stored in the drawing).
let lastMode: BoltHoleMode = 'both';

/** Forget the remembered choice (a new session starts with Both). */
export function resetBoltHolesMode() {
  lastMode = 'both';
}

function modeLabel(mode: BoltHoleMode, da = false) {
  if (da) return mode === 'both' ? 'Centermærker + delecirkel' : mode === 'marks' ? 'Centermærker' : 'Delecirkel';
  return mode === 'both' ? 'Center marks + pitch circle' : mode === 'marks' ? 'Center marks' : 'Pitch circle';
}

function circleSummary(fit: PitchCircleFit, da = false) {
  const n = fit.holes.length;
  const spacingText = fit.spacingDeg ? ` (${n} × ${fmt(fit.spacingDeg)}°)` : '';
  return (da ? `delecirkel Ø${fmt(fit.radius * 2).replace('.', ',')} gennem ${n} huller` : `pitch circle Ø${fmt(fit.radius * 2)} through ${n} holes`) +
    (da ? spacingText.replace('.', ',') : spacingText);
}

/** One pitch circle as circleSummary; several as "2 pitch circles Ø150 through 6 holes (6 × 60°) + Ø100 through 4 holes (4 × 90°)". */
function circlesSummary(fits: readonly PitchCircleFit[], da = false) {
  if (fits.length === 1) return circleSummary(fits[0], da);
  const each = fits.map((f) => circleSummary(f, da).replace(da ? /^delecirkel / : /^pitch circle /, '')).join(' + ');
  return da ? `${fits.length} delecirkler ${each}` : `${fits.length} pitch circles ${each}`;
}

function holesWord(n: number, da = false) {
  if (da) return `${n} ${n === 1 ? 'hul' : 'huller'}`;
  return `${n} hole${n === 1 ? '' : 's'}`;
}

function pickHoles(ids: readonly string[] = [], note?: string, mode?: BoltHoleMode): CommandActionResult {
  const res = createVerbFirstPickState(BOLTHOLES_CMD, 'the holes', note, ids);
  if (res.nextState) {
    // Pick holes keeps the chosen Both / Center marks / Pitch circle, like clicking a hole in the preview (User Test r3).
    if (mode) res.nextState.pendingText = mode;
    res.nextState.prompt = 'BOLTHOLES: Click the edge of each hole or drag a box around the holes, then press Enter:';
    res.nextState.promptDa = 'BOLTHOLES: Klik på kanten af hvert hul, eller træk en ramme om hullerne, og tryk Enter:';
  }
  return res;
}

/** Start (or refresh) the preview for the circles in `ids`. */
export function startBoltHoles(doc: CadDocument, ids: ReadonlySet<string>, requested?: BoltHoleMode): CommandActionResult {
  const { circles, ignored } = collectHoleCircles(doc, ids);
  const centers = holeCenters(circles);
  if (!centers.length) {
    return pickHoles([], ids.size ? 'BOLTHOLES: The selection has no circles. Click the holes, then press Enter.' : undefined);
  }
  const pitch = findPitchCircle(centers);
  // One pitch circle, or one per pattern when the selection holds two flanges (User Test r1 bank-f-060).
  const fits = boltPatternFits(centers, pitch);
  // Without a valid pitch circle the default is center marks only; an explicit choice is kept.
  const mode: BoltHoleMode = requested ?? (fits.length ? lastMode : 'marks');
  const plan = planBoltHoles(doc, centers, mode, fits);
  // What will be added, e.g. "Radial centerlines + pitch circle Ø150 through 8 holes (8 × 45°)".
  const what = (da: boolean) => {
    if (mode === 'marks' || !fits.length) return modeLabel(mode, da);
    const summary = circlesSummary(fits, da);
    if (mode === 'circle') return summary[0].toUpperCase() + summary.slice(1);
    return (da ? 'Radiale centerlinjer + ' : 'Radial centerlines + ') + summary;
  };
  const notes: string[] = [];
  const notesDa: string[] = [];
  // Also when it fell back to center marks by itself, so the reason is not only in the history.
  if (!pitch.ok && !fits.length && (mode !== 'marks' || !requested)) {
    const already = (t: string) => (mode === 'marks' ? t.replace(/, or choose Center marks\.$/, '.').replace(/, eller vælg Centermærker\.$/, '.') : t);
    notes.push(`No pitch circle: ${already(pitch.reason)}`);
    notesDa.push(`Ingen delecirkel: ${already(pitch.reasonDa)}`);
  }
  // With pitch circles the holes are the holes of the patterns; a circle in the middle (bore or outline) is not one,
  // also with Center marks (User Test r2).
  // Without a pitch circle the middle is still known when only one hole is off it (User Test r3).
  const middles = patternMiddles(fits, pitch);
  const patternHoles = fits.length ? fits.flatMap((f) => f.holes) : middles.length ? centers.filter((c) => !middles.includes(c)) : [];
  const middleCircles = middles.reduce((n, m) => n + m.count, 0);
  if (middleCircles) {
    const one = middleCircles === 1;
    if (mode === 'marks' || (!fits.length && mode === 'both')) {
      notes.push(one ? 'the circle in the middle also gets a center mark' : `the circles in the middle also get ${middles.length === 1 ? 'a center mark' : 'center marks'}`);
      notesDa.push(one ? 'cirklen i midten får også et centermærke' : `cirklerne i midten får også ${middles.length === 1 ? 'et centermærke' : 'centermærker'}`);
    } else if (plan.radial) {
      notes.push(one ? 'the circle in the middle gets the main centerlines' : 'the circles in the middle get the main centerlines');
      notesDa.push(one ? 'cirklen i midten får hovedcenterlinjerne' : 'cirklerne i midten får hovedcenterlinjerne');
    } else {
      notes.push(one ? 'the circle in the middle is left out of the pitch circle' : `the circles in the middle are left out of the pitch circle${fits.length > 1 ? 's' : ''}`);
      notesDa.push(one ? 'cirklen i midten er ikke med i delecirklen' : `cirklerne i midten er ikke med i ${fits.length > 1 ? 'delecirklerne' : 'delecirklen'}`);
    }
  }
  // Circles with the same center count as one hole; say so (User Test r2), in plain words (User Test r1 bank-f-060).
  const counted = patternHoles.length ? patternHoles : centers;
  const shared = counted.reduce((n, h) => n + h.count - 1, 0);
  if (shared) {
    notes.push(`${shared} ${shared === 1 ? 'circle has' : 'circles have'} the same center as another circle (for example a counterbore) and ${shared === 1 ? 'counts' : 'count'} with that hole`);
    notesDa.push(`${shared} ${shared === 1 ? 'cirkel har' : 'cirkler har'} samme centrum som en anden cirkel (fx en forsænkning) og tæller med det hul`);
  }
  if (ignored) {
    notes.push(`${ignored} object${ignored === 1 ? '' : 's'} that ${ignored === 1 ? 'is' : 'are'} not a circle ignored`);
    notesDa.push(`${ignored} ${ignored === 1 ? 'objekt, der ikke er en cirkel, er' : 'objekter, der ikke er cirkler, er'} sprunget over`);
  }
  if (!plan.entities.length && (mode === 'marks' || fits.length)) {
    notes.push(`Nothing to add: ${ALREADY[mode]}`);
    notesDa.push(`Intet at tilføje: ${danishBoltHolesText(ALREADY[mode]) ?? ALREADY[mode]}`);
  }
  const layerProblem = centerLayerProblem(doc);
  if (layerProblem) {
    notes.push(layerProblem);
    notesDa.push(danishBoltHolesText(layerProblem) ?? layerProblem);
  }
  const holeCount = patternHoles.length || centers.length;
  const head = `BOLTHOLES Preview · ${holesWord(holeCount)} · ${what(false)}`;
  const headDa = `BOLTHOLES Forhåndsvisning · ${holesWord(holeCount, true)} · ${what(true)}`;
  const tail = 'Click holes to add or remove them. Enter applies, Esc cancels.';
  const tailDa = 'Klik på huller for at tage dem med eller ud. Enter anvender, Esc annullerer.';
  const idList = [...ids];
  return {
    selection: new Set(idList),
    nextState: {
      name: BOLTHOLES_CMD,
      step: 0,
      mode: 'PICKOBJ',
      pendingText: mode,
      points: [],
      entityIds: idList,
      pendingEntities: plan.entities,
      prompt: [head, ...notes, tail].join(' · '),
      promptDa: [headDa, ...notesDa, tailDa].join(' · '),
      options: [
        { label: 'Apply', keyword: 'APPLY' },
        { label: 'Both', keyword: 'BOTH', pressed: mode === 'both' },
        { label: 'Center marks', keyword: 'MARKS', pressed: mode === 'marks' },
        { label: 'Pitch circle', keyword: 'CIRCLE', pressed: mode === 'circle' },
        { label: 'Pick holes', keyword: 'PICK' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
    },
  };
}

const ALREADY: Record<BoltHoleMode, string> = {
  both: 'These centerlines and the pitch circle are already in the drawing.',
  marks: 'These center marks are already in the drawing.',
  circle: 'This pitch circle is already in the drawing.',
};

/** Enter in the pick step: the preview for the picked holes, with the mode chosen before Pick holes. */
export function boltHolesPicked(state: ActiveCommandState, doc: CadDocument, ids: ReadonlySet<string>): CommandActionResult {
  const kept = state.pendingText === 'marks' || state.pendingText === 'circle' || state.pendingText === 'both' ? state.pendingText : undefined;
  return startBoltHoles(doc, ids, kept);
}

function currentMode(state: ActiveCommandState): BoltHoleMode {
  return state.pendingText === 'marks' || state.pendingText === 'circle' ? state.pendingText : 'both';
}

function apply(state: ActiveCommandState, doc: CadDocument): CommandActionResult {
  const mode = currentMode(state);
  const { circles } = collectHoleCircles(doc, state.entityIds ?? []);
  const centers = holeCenters(circles);
  if (!centers.length) return pickHoles([], 'BOLTHOLES: The holes are gone. Click the holes, then press Enter.');
  const layerProblem = centerLayerProblem(doc);
  if (layerProblem) return { nextState: state, logs: [`BOLTHOLES: Nothing added. ${layerProblem}`] };
  const pitch = findPitchCircle(centers);
  const fits = boltPatternFits(centers, pitch);
  if (mode !== 'marks' && !pitch.ok && !fits.length) {
    return { nextState: state, logs: [`BOLTHOLES: Nothing added. No pitch circle: ${pitch.reason}`] };
  }
  const plan = planBoltHoles(doc, centers, mode, fits);
  lastMode = mode;
  if (!plan.entities.length) {
    return { nextState: null, selection: new Set(), logs: [`BOLTHOLES: Nothing added. ${ALREADY[mode]}`] };
  }
  const added = plan.entities;
  const layers = plan.layers;
  const parts: string[] = [];
  if (plan.radial) {
    if (plan.marks) parts.push(`radial centerlines on ${holesWord(plan.marks)}`);
    if (plan.axes) parts.push(plan.axes === 1 ? '1 main centerline' : `${plan.axes} main centerlines`);
  } else if (plan.marks) {
    const middles = new Set(patternMiddles(fits, pitch));
    const inMiddle = plan.markedCenters.filter((h) => middles.has(h)).length;
    if (plan.marks > inMiddle) parts.push(`center marks on ${holesWord(plan.marks - inMiddle)}`);
    if (inMiddle) parts.push(inMiddle === 1 ? 'a center mark in the middle' : `center marks in ${inMiddle} middles`);
  }
  if (plan.circleFits.length) parts.push(circlesSummary(plan.circleFits));
  return {
    nextState: null,
    executed: true,
    pushUndo: true,
    selection: new Set(),
    docPatch: (d) => ({ ...d, ...(layers && !d.layers.some((l) => l.name === 'CENTER') ? { layers } : {}), entities: [...d.entities, ...added] }),
    logs: [`BOLTHOLES: Added ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]} on the CENTER layer. Ctrl+Z undoes.`],
  };
}

export function boltHolesInput(state: ActiveCommandState, input: string, doc: CadDocument): CommandActionResult {
  const k = input.trim().toUpperCase();
  const ids = new Set(state.entityIds ?? []);
  if (k === 'CANCEL') return { nextState: null, selection: new Set(), logs: ['BOLTHOLES: Cancelled. Nothing added.'] };
  if (k === 'PICK') return pickHoles(state.entityIds, undefined, currentMode(state));
  if (k === 'BOTH' || k === 'B') return startBoltHoles(doc, ids, 'both');
  if (k === 'MARKS' || k === 'M') return startBoltHoles(doc, ids, 'marks');
  if (k === 'CIRCLE' || k === 'C') return startBoltHoles(doc, ids, 'circle');
  if (!k || k === 'APPLY' || k === 'A') return apply(state, doc);
  return { nextState: state, logs: ['BOLTHOLES: Choose Apply, Both, Center marks, Pitch circle, Pick holes or Cancel.'] };
}

/** In the preview a click on a hole adds it to or removes it from the pattern. */
export function boltHolesPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult {
  const hit = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'circle' || e.type === 'insert');
  const mode = currentMode(state);
  if (!hit) return { nextState: state, logs: ['BOLTHOLES: No hole here. Click a circle to add or remove it, or press Enter to apply.'] };
  const ids = new Set(state.entityIds ?? []);
  if (ids.has(hit.id)) ids.delete(hit.id);
  else ids.add(hit.id);
  if (!collectHoleCircles(doc, ids).circles.length) {
    return pickHoles([], 'BOLTHOLES: No holes left. Click the holes, then press Enter.', mode);
  }
  return startBoltHoles(doc, ids, mode);
}

export function boltHolesPreview(state: ActiveCommandState): CommandPreview {
  return { entities: state.pendingEntities ?? [], rubberBands: [] };
}
