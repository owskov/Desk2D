import { Arc2D, Circle2D, CurvePrimitive, DEG2RAD, EPS, Point2D, PolylineVertex, Segment2D, TWO_PI } from './types';
import {
  add,
  angleBetweenPoints,
  arcSweepCCW,
  cross,
  dist,
  dot,
  isAngleOnArc,
  norm,
  normalizeAngle,
  normalizeAngleSigned,
  perp,
  polarPoint,
  projectPointOnLine,
  rotatePoint,
  scale,
  signedDistPointToLine,
  sub,
} from './vec';
import { arcAngleTol, intersectCircleCircle, intersectInfiniteLineCircle, intersectInfiniteLines } from './intersections';
import { arcToBulge, bulgeToArc, closestPointOnArc, polygonSignedArea, samplePolyline } from './curves';
import { bboxFromPoints } from './bbox';

export interface TtrCandidate {
  center: Point2D;
  t1: Point2D;
  t2: Point2D;
}

/**
 * Enumerate all circles of `radius` tangent to two primitives (line/ray/xline or circle/arc),
 * together with their exact tangency points `t1` (on `p1`) and `t2` (on `p2`).
 */
export function circleTTRCandidates(
  p1: CurvePrimitive,
  p2: CurvePrimitive,
  radius: number,
): TtrCandidate[] {
  if (!Number.isFinite(radius) || radius <= 1e-7) return [];

  const isLin = (p: CurvePrimitive): p is Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }> =>
    p.kind === 'segment' || p.kind === 'ray' || p.kind === 'xline';
  const isRound = (p: CurvePrimitive): p is Extract<CurvePrimitive, { kind: 'circle' | 'arc' }> =>
    p.kind === 'circle' || p.kind === 'arc';
  const linPts = (p: Extract<CurvePrimitive, { kind: 'segment' | 'ray' | 'xline' }>): [Point2D, Point2D] =>
    p.kind === 'segment' ? [p.p1, p.p2] : [p.origin, add(p.origin, p.dir)];

  const circleTanPoint = (
    c: Extract<CurvePrimitive, { kind: 'circle' | 'arc' }>,
    fc: Point2D,
    isExternal: boolean,
  ): Point2D | null => {
    const v = sub(fc, c.center);
    const dCenter = Math.hypot(v.x, v.y);
    if (dCenter < EPS) return null;
    // External (d = r + R) or internal inside (d = r - R, r >= R): tangent lies along +(fc - C).
    // Enclosing internal (d = R - r, r < R): tangent lies on the opposite side -(fc - C).
    const dirSign = isExternal || c.radius >= radius ? 1 : -1;
    return add(c.center, scale(v, (dirSign * c.radius) / dCenter));
  };

  const out: TtrCandidate[] = [];
  const pushValid = (center: Point2D, t1: Point2D | null, t2: Point2D | null) => {
    if (!t1 || !t2) return;
    const coordScale = Math.max(
      1,
      radius,
      Math.abs(center.x),
      Math.abs(center.y),
      Math.abs(t1.x),
      Math.abs(t1.y),
      Math.abs(t2.x),
      Math.abs(t2.y),
    );
    const tanTol = Math.max(1e-7, Math.min(1e-3, radius * 1e-4), 256 * Number.EPSILON * coordScale);
    if (Math.abs(dist(center, t1) - radius) <= tanTol && Math.abs(dist(center, t2) - radius) <= tanTol) {
      out.push({ center, t1, t2 });
    }
  };

  if (isLin(p1) && isLin(p2)) {
    const [a1, a2] = linPts(p1);
    const [b1, b2] = linPts(p2);
    const n1 = perp(norm(sub(a2, a1)));
    const n2 = perp(norm(sub(b2, b1)));
    for (const s1 of [-1, 1]) {
      for (const s2 of [-1, 1]) {
        const hit = intersectInfiniteLines(
          add(a1, scale(n1, s1 * radius)),
          add(a2, scale(n1, s1 * radius)),
          add(b1, scale(n2, s2 * radius)),
          add(b2, scale(n2, s2 * radius)),
        );
        if (!hit) continue;
        const t1 = projectPointOnLine(hit.point, a1, a2).point;
        const t2 = projectPointOnLine(hit.point, b1, b2).point;
        pushValid(hit.point, t1, t2);
      }
    }
  } else if (isLin(p1) && isRound(p2)) {
    const [a1, a2] = linPts(p1);
    const n1 = perp(norm(sub(a2, a1)));
    const offsets: ReadonlyArray<{ rc: number; isExternal: boolean }> = [
      { rc: p2.radius + radius, isExternal: true },
      { rc: Math.abs(p2.radius - radius), isExternal: false },
    ];
    for (const s1 of [-1, 1]) {
      const la = add(a1, scale(n1, s1 * radius));
      const lb = add(a2, scale(n1, s1 * radius));
      for (const { rc, isExternal } of offsets) {
        if (rc < EPS) continue;
        for (const h of intersectInfiniteLineCircle(la, lb, { center: p2.center, radius: rc })) {
          const t1 = projectPointOnLine(h.point, a1, a2).point;
          const t2 = circleTanPoint(p2, h.point, isExternal);
          pushValid(h.point, t1, t2);
        }
      }
    }
  } else if (isRound(p1) && isLin(p2)) {
    for (const c of circleTTRCandidates(p2, p1, radius)) {
      out.push({ center: c.center, t1: c.t2, t2: c.t1 });
    }
  } else if (isRound(p1) && isRound(p2)) {
    const off1: ReadonlyArray<{ rc: number; isExternal: boolean }> = [
      { rc: p1.radius + radius, isExternal: true },
      { rc: Math.abs(p1.radius - radius), isExternal: false },
    ];
    const off2: ReadonlyArray<{ rc: number; isExternal: boolean }> = [
      { rc: p2.radius + radius, isExternal: true },
      { rc: Math.abs(p2.radius - radius), isExternal: false },
    ];
    for (const { rc: r1, isExternal: ext1 } of off1) {
      if (r1 < EPS) continue;
      for (const { rc: r2, isExternal: ext2 } of off2) {
        if (r2 < EPS) continue;
        for (const fc of intersectCircleCircle({ center: p1.center, radius: r1 }, { center: p2.center, radius: r2 })) {
          const t1 = circleTanPoint(p1, fc, ext1);
          const t2 = circleTanPoint(p2, fc, ext2);
          pushValid(fc, t1, t2);
        }
      }
    }
  }

  return out;
}

export interface FilletResult {
  seg1: Segment2D;
  seg2: Segment2D;
  arc: Arc2D | null;
}

/**
 * Compute AutoCAD FILLET between two line segments with radius R >= 0.
 * Click points pick which side of the intersection corner is kept!
 */
export function computeFilletLines(
  s1: Segment2D,
  s2: Segment2D,
  radius: number,
  click1: Point2D,
  click2: Point2D,
): FilletResult | null {
  const hit = intersectInfiniteLines(s1.p1, s1.p2, s2.p1, s2.p2);
  if (!hit) return null;
  const corner = hit.point;

  // Determine direction from corner toward kept side of each line based on clicks
  const proj1 = projectPointOnLine(click1, s1.p1, s1.p2).point;
  const proj2 = projectPointOnLine(click2, s2.p1, s2.p2).point;

  const rawDir1 = sub(proj1, corner);
  const rawDir2 = sub(proj2, corner);
  const u1 = dist(proj1, corner) > 1e-6 ? norm(rawDir1) : norm(sub(s1.p2, s1.p1));
  const u2 = dist(proj2, corner) > 1e-6 ? norm(rawDir2) : norm(sub(s2.p2, s2.p1));

  // Keep the far endpoint of each segment on the kept side
  const keepEnd1 =
    dot(sub(s1.p1, corner), u1) >= dot(sub(s1.p2, corner), u1) ? s1.p1 : s1.p2;
  const keepEnd2 =
    dot(sub(s2.p1, corner), u2) >= dot(sub(s2.p2, corner), u2) ? s2.p1 : s2.p2;

  if (radius <= 1e-7) {
    // Sharp corner join (Fillet R=0)
    return {
      seg1: { p1: keepEnd1, p2: corner },
      seg2: { p1: keepEnd2, p2: corner },
      arc: null,
    };
  }

  const cosTheta = Math.max(-1, Math.min(1, dot(u1, u2)));
  const theta = Math.acos(cosTheta);
  if (theta < 1e-5 || Math.abs(theta - Math.PI) < 1e-5) return null;

  const halfTheta = theta * 0.5;
  const tanDist = radius / Math.tan(halfTheta);
  const centerDist = radius / Math.sin(halfTheta);

  // Reject fillet radius when either tangent point falls beyond the kept endpoint of its segment
  const leg1 = dot(sub(keepEnd1, corner), u1);
  const leg2 = dot(sub(keepEnd2, corner), u2);
  if (leg1 < 1e-6 || leg2 < 1e-6 || tanDist > leg1 + 1e-6 || tanDist > leg2 + 1e-6) {
    return null;
  }

  const bisector = norm(add(u1, u2));
  const center = add(corner, scale(bisector, centerDist));
  const t1 = add(corner, scale(u1, tanDist));
  const t2 = add(corner, scale(u2, tanDist));

  const a1 = normalizeAngle(angleBetweenPoints(center, t1));
  const a2 = normalizeAngle(angleBetweenPoints(center, t2));

  // Pick the minor arc between t1 and t2 (sweep < PI)
  const sweep12 = arcSweepCCW(a1, a2);
  const arc: Arc2D =
    sweep12 <= Math.PI + 1e-6
      ? { center, radius, startAngle: a1, endAngle: a2, clockwise: false }
      : { center, radius, startAngle: a2, endAngle: a1, clockwise: false };

  return {
    seg1: { p1: keepEnd1, p2: t1 },
    seg2: { p1: keepEnd2, p2: t2 },
    arc,
  };
}

export interface FilletLineArcResult {
  seg: Segment2D;
  trimmedArc: Arc2D;
  filletArc: Arc2D | null;
}

export interface FilletLineCircleResult {
  seg: Segment2D;
  filletArc: Arc2D;
}

export type FilletRoundInput =
  | ({ kind: 'circle' } & Circle2D)
  | ({ kind: 'arc' } & Arc2D);

export interface FilletCurvesResult {
  updated1: Arc2D | null;
  updated2: Arc2D | null;
  filletArc: Arc2D | null;
}

function trimArcToTangentPoint(arc: Arc2D, clickArc: Point2D, tanPt: Point2D): Arc2D | null {
  const aStart = arc.clockwise ? normalizeAngle(arc.endAngle) : normalizeAngle(arc.startAngle);
  const aEnd = arc.clockwise ? normalizeAngle(arc.startAngle) : normalizeAngle(arc.endAngle);
  const clickArcAngle = normalizeAngle(angleBetweenPoints(arc.center, clickArc));
  const tAng = normalizeAngle(angleBetweenPoints(arc.center, tanPt));
  const origSweep = arcSweepCCW(aStart, aEnd);
  if (origSweep < 1e-5) return null;
  let clickOff = normalizeAngle(clickArcAngle - aStart);
  if (clickOff > origSweep) {
    clickOff = clickOff - origSweep < TWO_PI - clickOff ? origSweep : 0;
  }
  const tanOff = normalizeAngle(tAng - aStart);
  const endOff = normalizeAngle(aEnd - tAng);
  const atStart = tanOff < 1e-5 || tanOff > TWO_PI - 1e-5;
  const atEnd = endOff < 1e-5 || endOff > TWO_PI - 1e-5;
  if (atStart || atEnd) {
    return { center: { ...arc.center }, radius: arc.radius, startAngle: aStart, endAngle: aEnd, clockwise: false };
  }
  const tanOnArc = isAngleOnArc(tAng, aStart, aEnd, false, 1e-5);
  if (tanOnArc) {
    if (clickOff <= tanOff) {
      if (tanOff < 1e-5) return null;
      return { center: { ...arc.center }, radius: arc.radius, startAngle: aStart, endAngle: tAng, clockwise: false };
    }
    if (endOff < 1e-5) return null;
    return { center: { ...arc.center }, radius: arc.radius, startAngle: tAng, endAngle: aEnd, clockwise: false };
  }
  // Tangent lies outside current arc span — extend the closer arc endpoint to tAng
  const extEnd = normalizeAngle(tAng - aEnd);
  const extStart = normalizeAngle(aStart - tAng);
  if (extEnd <= extStart) {
    if (origSweep + extEnd > TWO_PI - 1e-5) return null;
    return { center: { ...arc.center }, radius: arc.radius, startAngle: aStart, endAngle: tAng, clockwise: false };
  }
  if (origSweep + extStart > TWO_PI - 1e-5) return null;
  return { center: { ...arc.center }, radius: arc.radius, startAngle: tAng, endAngle: aEnd, clockwise: false };
}

function trimLineToTangentPoint(seg: Segment2D, clickLine: Point2D, tanPt: Point2D): Segment2D | null {
  const projClickLine = projectPointOnLine(clickLine, seg.p1, seg.p2).point;
  const dir = norm(sub(seg.p2, seg.p1));
  const sClick = dot(sub(projClickLine, tanPt), dir);
  const s1 = dot(sub(seg.p1, tanPt), dir);
  const s2 = dot(sub(seg.p2, tanPt), dir);
  const keepEnd =
    Math.abs(sClick) <= 1e-6
      ? Math.abs(s2) >= Math.abs(s1)
        ? seg.p2
        : seg.p1
      : sClick > 0
        ? s2 >= s1
          ? seg.p2
          : seg.p1
        : s1 <= s2
          ? seg.p1
          : seg.p2;
  const minKeepLen = Math.min(1e-5, Math.max(1e-7, dist(seg.p1, seg.p2) * 1e-6));
  if (dist(keepEnd, tanPt) < minKeepLen) return null;
  // Reject if tangent point is strictly past keepEnd on the opposite side of clickLine
  if (sClick > 1e-6 && dot(sub(keepEnd, tanPt), dir) < -1e-6) return null;
  if (sClick < -1e-6 && dot(sub(keepEnd, tanPt), dir) > 1e-6) return null;
  return { p1: keepEnd, p2: tanPt };
}

function buildFilletArcBetween(
  center: Point2D,
  radius: number,
  t1: Point2D,
  t2: Point2D,
  opts?: { incomingDirAtT1?: Point2D; click1?: Point2D; click2?: Point2D },
): Arc2D {
  const fa1 = normalizeAngle(angleBetweenPoints(center, t1));
  const fa2 = normalizeAngle(angleBetweenPoints(center, t2));
  const sw12 = arcSweepCCW(fa1, fa2);
  if (Math.abs(sw12 - Math.PI) < 1e-4) {
    if (opts?.incomingDirAtT1) {
      const ccwTan1 = { x: -Math.sin(fa1), y: Math.cos(fa1) };
      if (dot(opts.incomingDirAtT1, ccwTan1) >= 0) {
        return { center, radius, startAngle: fa1, endAngle: fa2, clockwise: false };
      }
      return { center, radius, startAngle: fa2, endAngle: fa1, clockwise: false };
    }
    if (opts?.click1 && opts?.click2) {
      const midA = polarPoint(center, radius, fa1 + Math.PI * 0.5);
      const midB = polarPoint(center, radius, fa2 + Math.PI * 0.5);
      const dA = dist(midA, opts.click1) + dist(midA, opts.click2);
      const dB = dist(midB, opts.click1) + dist(midB, opts.click2);
      return dA <= dB
        ? { center, radius, startAngle: fa1, endAngle: fa2, clockwise: false }
        : { center, radius, startAngle: fa2, endAngle: fa1, clockwise: false };
    }
  }
  return sw12 <= Math.PI + 1e-6
    ? { center, radius, startAngle: fa1, endAngle: fa2, clockwise: false }
    : { center, radius, startAngle: fa2, endAngle: fa1, clockwise: false };
}

/**
 * Compute AutoCAD FILLET between a line segment and an arc with radius R >= 0.
 * Click points pick which candidate tangent/intersection and which sides are kept.
 */
export function computeFilletLineArc(
  seg: Segment2D,
  arc: Arc2D,
  radius: number,
  clickLine: Point2D,
  clickArc: Point2D,
): FilletLineArcResult | null {
  const segLen = dist(seg.p1, seg.p2);
  if (segLen < EPS || arc.radius < EPS) return null;
  const aStart = arc.clockwise ? normalizeAngle(arc.endAngle) : normalizeAngle(arc.startAngle);
  const aEnd = arc.clockwise ? normalizeAngle(arc.startAngle) : normalizeAngle(arc.endAngle);
  const arcStartPt = polarPoint(arc.center, arc.radius, aStart);
  const arcEndPt = polarPoint(arc.center, arc.radius, aEnd);

  if (radius <= 1e-7) {
    const hits = intersectInfiniteLineCircle(seg.p1, seg.p2, { center: arc.center, radius: arc.radius });
    if (hits.length === 0) return null;
    const midHint = { x: (clickLine.x + clickArc.x) * 0.5, y: (clickLine.y + clickArc.y) * 0.5 };
    hits.sort((a, b) => dist(a.point, midHint) - dist(b.point, midHint));
    for (const h of hits) {
      const trimmedSeg = trimLineToTangentPoint(seg, clickLine, h.point);
      const trimmedArc = trimArcToTangentPoint(arc, clickArc, h.point);
      if (trimmedSeg && trimmedArc) {
        return { seg: trimmedSeg, trimmedArc, filletArc: null };
      }
    }
    return null;
  }

  const rawCandidates = circleTTRCandidates(
    { kind: 'segment', p1: seg.p1, p2: seg.p2 },
    { kind: 'arc', center: arc.center, radius: arc.radius, startAngle: aStart, endAngle: aEnd, clockwise: false },
    radius,
  );
  const candidates = rawCandidates.map((c) => {
    const onArcBonus = isAngleOnArc(normalizeAngle(angleBetweenPoints(arc.center, c.t2)), aStart, aEnd, false, 1e-4)
      ? 0
      : Math.min(dist(c.t2, arcStartPt), dist(c.t2, arcEndPt));
    const score = dist(c.t1, clickLine) + dist(c.t2, clickArc) + onArcBonus * 0.5;
    return { center: c.center, tLine: c.t1, tArc: c.t2, score };
  });
  const midHint = { x: (clickLine.x + clickArc.x) * 0.5, y: (clickLine.y + clickArc.y) * 0.5 };
  candidates.sort((a, b) => {
    if (Math.abs(a.score - b.score) > 1e-9) return a.score - b.score;
    return dist(a.center, midHint) - dist(b.center, midHint);
  });

  const minChord = 1e-6 * Math.max(1, radius);
  for (const cand of candidates) {
    if (dist(cand.tLine, cand.tArc) < minChord) continue;
    const trimmedSeg = trimLineToTangentPoint(seg, clickLine, cand.tLine);
    const trimmedArc = trimArcToTangentPoint(arc, clickArc, cand.tArc);
    if (!trimmedSeg || !trimmedArc) continue;
    const filletArc = buildFilletArcBetween(cand.center, radius, cand.tLine, cand.tArc, {
      incomingDirAtT1: norm(sub(cand.tLine, trimmedSeg.p1)),
      click1: clickLine,
      click2: clickArc,
    });
    return { seg: trimmedSeg, trimmedArc, filletArc };
  }
  return null;
}

/**
 * Compute FILLET between a line segment and a full circle with radius R > 0.
 * The line is trimmed or extended to its tangency point; the circle is never trimmed.
 */
export function computeFilletLineCircle(
  seg: Segment2D,
  circle: Circle2D,
  radius: number,
  clickLine: Point2D,
  clickCircle: Point2D,
): FilletLineCircleResult | null {
  if (!Number.isFinite(radius) || radius <= 1e-7) return null;
  if (dist(seg.p1, seg.p2) < EPS || circle.radius < EPS) return null;
  const raw = circleTTRCandidates(
    { kind: 'segment', p1: seg.p1, p2: seg.p2 },
    { kind: 'circle', center: circle.center, radius: circle.radius },
    radius,
  );
  if (raw.length === 0) return null;
  const midHint = { x: (clickLine.x + clickCircle.x) * 0.5, y: (clickLine.y + clickCircle.y) * 0.5 };
  const scored = raw
    .map((c) => ({ ...c, score: dist(c.t1, clickLine) + dist(c.t2, clickCircle) }))
    .sort((a, b) => {
      if (Math.abs(a.score - b.score) > 1e-9) return a.score - b.score;
      return dist(a.center, midHint) - dist(b.center, midHint);
    });
  const minChord = 1e-6 * Math.max(1, radius);
  for (const cand of scored) {
    if (dist(cand.t1, cand.t2) < minChord) continue;
    const trimmedSeg = trimLineToTangentPoint(seg, clickLine, cand.t1);
    if (!trimmedSeg) continue;
    const filletArc = buildFilletArcBetween(cand.center, radius, cand.t1, cand.t2, {
      incomingDirAtT1: norm(sub(cand.t1, trimmedSeg.p1)),
      click1: clickLine,
      click2: clickCircle,
    });
    return { seg: trimmedSeg, filletArc };
  }
  return null;
}

/**
 * Compute FILLET between two circular curves (circle-circle, arc-circle, circle-arc, or arc-arc).
 * Circles are never trimmed; arcs are trimmed or extended to their tangency/intersection point.
 * With R = 0, only arc-arc is valid (creates a sharp corner at their nearest intersection).
 */
export function computeFilletTwoCirclesOrArcs(
  c1: FilletRoundInput,
  c2: FilletRoundInput,
  radius: number,
  click1: Point2D,
  click2: Point2D,
): FilletCurvesResult | null {
  if (!Number.isFinite(radius) || radius < 0 || c1.radius < EPS || c2.radius < EPS) return null;

  const arcMeta = (c: FilletRoundInput) => {
    if (c.kind !== 'arc') return null;
    const aStart = c.clockwise ? normalizeAngle(c.endAngle) : normalizeAngle(c.startAngle);
    const aEnd = c.clockwise ? normalizeAngle(c.startAngle) : normalizeAngle(c.endAngle);
    return {
      aStart,
      aEnd,
      startPt: polarPoint(c.center, c.radius, aStart),
      endPt: polarPoint(c.center, c.radius, aEnd),
    };
  };
  const m1 = arcMeta(c1);
  const m2 = arcMeta(c2);

  if (radius <= 1e-7) {
    if (c1.kind !== 'arc' || c2.kind !== 'arc') return null;
    const hits = intersectCircleCircle(
      { center: c1.center, radius: c1.radius },
      { center: c2.center, radius: c2.radius },
    );
    if (hits.length === 0) return null;
    hits.sort((a, b) => dist(a, click1) + dist(a, click2) - (dist(b, click1) + dist(b, click2)));
    for (const h of hits) {
      const u1 = trimArcToTangentPoint(c1, click1, h);
      const u2 = trimArcToTangentPoint(c2, click2, h);
      if (u1 && u2) {
        return { updated1: u1, updated2: u2, filletArc: null };
      }
    }
    return null;
  }

  const raw = circleTTRCandidates(c1, c2, radius);
  if (raw.length === 0) return null;
  const midHint = { x: (click1.x + click2.x) * 0.5, y: (click1.y + click2.y) * 0.5 };
  const onArcPenalty = (meta: ReturnType<typeof arcMeta>, center: Point2D, tanPt: Point2D): number => {
    if (!meta) return 0;
    const ang = normalizeAngle(angleBetweenPoints(center, tanPt));
    if (isAngleOnArc(ang, meta.aStart, meta.aEnd, false, 1e-4)) return 0;
    return Math.min(dist(tanPt, meta.startPt), dist(tanPt, meta.endPt)) * 0.5;
  };
  const scored = raw
    .map((c) => ({
      ...c,
      score:
        dist(c.t1, click1) +
        dist(c.t2, click2) +
        onArcPenalty(m1, c1.center, c.t1) +
        onArcPenalty(m2, c2.center, c.t2),
    }))
    .sort((a, b) => {
      if (Math.abs(a.score - b.score) > 1e-9) return a.score - b.score;
      return dist(a.center, midHint) - dist(b.center, midHint);
    });

  const minChord = 1e-6 * Math.max(1, radius);
  for (const cand of scored) {
    if (dist(cand.t1, cand.t2) < minChord) continue;
    const u1 = c1.kind === 'arc' ? trimArcToTangentPoint(c1, click1, cand.t1) : null;
    if (c1.kind === 'arc' && !u1) continue;
    const u2 = c2.kind === 'arc' ? trimArcToTangentPoint(c2, click2, cand.t2) : null;
    if (c2.kind === 'arc' && !u2) continue;
    const filletArc = buildFilletArcBetween(cand.center, radius, cand.t1, cand.t2, { click1, click2 });
    return { updated1: u1, updated2: u2, filletArc };
  }
  return null;
}

export interface ChamferResult {
  seg1: Segment2D;
  seg2: Segment2D;
  chamferLine: Segment2D | null;
}

/**
 * Compute AutoCAD CHAMFER between two line segments with distances d1, d2 >= 0.
 */
export function computeChamferLines(
  s1: Segment2D,
  s2: Segment2D,
  d1: number,
  d2: number,
  click1: Point2D,
  click2: Point2D,
): ChamferResult | null {
  const hit = intersectInfiniteLines(s1.p1, s1.p2, s2.p1, s2.p2);
  if (!hit) return null;
  const corner = hit.point;

  const proj1 = projectPointOnLine(click1, s1.p1, s1.p2).point;
  const proj2 = projectPointOnLine(click2, s2.p1, s2.p2).point;
  const u1 = dist(proj1, corner) > 1e-6 ? norm(sub(proj1, corner)) : norm(sub(s1.p2, s1.p1));
  const u2 = dist(proj2, corner) > 1e-6 ? norm(sub(proj2, corner)) : norm(sub(s2.p2, s2.p1));

  const keepEnd1 =
    dot(sub(s1.p1, corner), u1) >= dot(sub(s1.p2, corner), u1) ? s1.p1 : s1.p2;
  const keepEnd2 =
    dot(sub(s2.p1, corner), u2) >= dot(sub(s2.p2, corner), u2) ? s2.p1 : s2.p2;

  if (d1 <= 1e-7 && d2 <= 1e-7) {
    return {
      seg1: { p1: keepEnd1, p2: corner },
      seg2: { p1: keepEnd2, p2: corner },
      chamferLine: null,
    };
  }

  const leg1 = dot(sub(keepEnd1, corner), u1);
  const leg2 = dot(sub(keepEnd2, corner), u2);
  if (leg1 < 1e-6 || leg2 < 1e-6 || d1 > leg1 + 1e-6 || d2 > leg2 + 1e-6) {
    return null;
  }

  const c1 = add(corner, scale(u1, d1));
  const c2 = add(corner, scale(u2, d2));

  return {
    seg1: { p1: keepEnd1, p2: c1 },
    seg2: { p1: keepEnd2, p2: c2 },
    chamferLine: { p1: c1, p2: c2 },
  };
}

// ---------- OFFSET ----------

export function offsetSegment(seg: Segment2D, distance: number, sidePoint: Point2D): Segment2D {
  const dir = norm(sub(seg.p2, seg.p1));
  const leftNormal = perp(dir);
  const side = signedDistPointToLine(sidePoint, seg.p1, seg.p2);
  const sign = side >= 0 ? 1 : -1;
  const delta = scale(leftNormal, sign * Math.abs(distance));
  return {
    p1: add(seg.p1, delta),
    p2: add(seg.p2, delta),
  };
}

export function offsetCircle(circle: Circle2D, distance: number, sidePoint: Point2D): Circle2D | null {
  const d = dist(sidePoint, circle.center);
  const newR = d >= circle.radius ? circle.radius + Math.abs(distance) : circle.radius - Math.abs(distance);
  if (newR <= 1e-6) return null;
  return { center: { ...circle.center }, radius: newR };
}

export function offsetArc(arc: Arc2D, distance: number, sidePoint: Point2D): Arc2D | null {
  const d = dist(sidePoint, arc.center);
  const newR = d >= arc.radius ? arc.radius + Math.abs(distance) : arc.radius - Math.abs(distance);
  if (newR <= 1e-6) return null;
  return { ...arc, center: { ...arc.center }, radius: newR };
}

import {
  offsetPolylineDetailed,
  offsetPolylineSigned,
  type OffsetPolylinePart,
  type OffsetPolylineResult,
  type OffsetPolylineStatus,
} from './polylineOffset';

export {
  offsetPolylineDetailed,
  offsetPolylineSigned,
  type OffsetPolylinePart,
  type OffsetPolylineResult,
  type OffsetPolylineStatus,
};

/**
 * Mitered parallel offset of an open or closed polyline (supporting both straight segments and true
 * concentric bulge-arc segments, narrow-neck splitting, notch closing, and UTM-safe precision).
 * Returns the primary (largest) non-self-intersecting result loop/chain, or `null` if invalid,
 * self-intersecting, or collapsed. Use `offsetPolylineDetailed` to retrieve all split parts and status.
 */
export function offsetPolyline(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  distance: number,
  sidePoint: Point2D,
): PolylineVertex[] | null {
  const res = offsetPolylineDetailed(vertices, closed, distance, sidePoint);
  if (res.status !== 'ok' || res.polylines.length === 0) return null;
  return res.polylines[0].vertices;
}

// ---------- TRIM & EXTEND ----------

/**
 * Trim a segment at sorted cut parameters in (0, 1), removing the sub-interval containing `clickT`.
 * Returns remaining segments (0, 1, or 2), or null if no cut trims the segment.
 */
export function trimSegmentByParams(
  seg: Segment2D,
  cutParams: readonly number[],
  clickT: number,
  removedOnly = false,
): Segment2D[] | null {
  const segLen = dist(seg.p1, seg.p2);
  // Scale parametric margin inversely with segment length so 10 km UTM lines keep 1e-5 world-unit precision
  const tEps = segLen > EPS ? Math.min(1e-5, Math.max(1e-11, 1e-5 / segLen)) : 1e-5;
  const cuts = cutParams
    .filter((t) => t > tEps && t < 1 - tEps)
    .sort((a, b) => a - b);

  // Deduplicate close parameters
  const uniq: number[] = [];
  for (const t of cuts) {
    if (uniq.length === 0 || t - uniq[uniq.length - 1] > tEps) {
      uniq.push(t);
    }
  }
  if (uniq.length === 0) return null;

  const stops = [0, ...uniq, 1];
  const clampedClick = Math.max(0, Math.min(1, clickT));
  const clickEps = Math.min(1e-6, tEps);
  let removeIdx = stops.length - 2;
  for (let i = 0; i < stops.length - 1; i++) {
    if (clampedClick >= stops[i] - clickEps && clampedClick <= stops[i + 1] + clickEps) {
      removeIdx = i;
      break;
    }
  }

  const remaining: Segment2D[] = [];
  const pAt = (t: number): Point2D => ({
    x: seg.p1.x + (seg.p2.x - seg.p1.x) * t,
    y: seg.p1.y + (seg.p2.y - seg.p1.y) * t,
  });

  if (removedOnly) return [{ p1: pAt(stops[removeIdx]), p2: pAt(stops[removeIdx + 1]) }];
  // Merge contiguous kept intervals on left and right of removed interval
  if (removeIdx > 0) {
    remaining.push({ p1: pAt(0), p2: pAt(stops[removeIdx]) });
  }
  if (removeIdx < stops.length - 2) {
    remaining.push({ p1: pAt(stops[removeIdx + 1]), p2: pAt(1) });
  }
  return remaining;
}

/**
 * Trim a Circle using >= 2 intersection angles around the circle, removing the arc containing `clickAngle`.
 */
export function trimCircleByAngles(
  circle: Circle2D,
  cutAngles: readonly number[],
  clickAngle: number,
): Arc2D | null {
  const normAngles = cutAngles.map(normalizeAngle).sort((a, b) => a - b);
  const uniq: number[] = [];
  for (const a of normAngles) {
    if (uniq.length === 0 || a - uniq[uniq.length - 1] > 1e-5) {
      uniq.push(a);
    }
  }
  if (uniq.length >= 2 && TWO_PI - (uniq[uniq.length - 1] - uniq[0]) < 1e-5) {
    uniq.pop();
  }
  if (uniq.length < 2) return null;

  const ca = normalizeAngle(clickAngle);
  // Find interval [uniq[i], uniq[(i+1)%n]] containing ca
  let hitIdx = uniq.length - 1;
  for (let i = 0; i < uniq.length; i++) {
    const start = uniq[i];
    const end = uniq[(i + 1) % uniq.length];
    if (isAngleOnArc(ca, start, end, false, 1e-5)) {
      hitIdx = i;
      break;
    }
  }

  // Remaining arc goes CCW from end of removed interval to start of removed interval
  const startAngle = uniq[(hitIdx + 1) % uniq.length];
  const endAngle = uniq[hitIdx];
  return {
    center: { ...circle.center },
    radius: circle.radius,
    startAngle,
    endAngle,
    clockwise: false,
  };
}

// normalizeAngle snaps angles just below 2π to zero. On a large radius that
// can discard a distinct cut before we apply the distance-based tolerance.
function wrapEditAngle(angle: number): number {
  const remainder = angle % TWO_PI;
  return remainder < 0 ? remainder + TWO_PI : remainder;
}

/** Trim an arc using intersection angles along its CCW sweep. */
export function trimArcByAngles(
  arc: Arc2D,
  cutAngles: readonly number[],
  clickAngle: number,
  removedOnly = false,
): Arc2D[] | null {
  // Normalize to CCW representation
  const start = wrapEditAngle(arc.clockwise ? arc.endAngle : arc.startAngle);
  const end = wrapEditAngle(arc.clockwise ? arc.startAngle : arc.endAngle);
  const totalSweep = wrapEditAngle(end - start) || TWO_PI;
  // Use the same distance tolerance as arc intersections, even near either endpoint.
  const cutTol = arcAngleTol(arc.radius);
  const pickTol = arcAngleTol(arc.radius, 1e-6);

  const cutOffsets = cutAngles
    .map((a) => wrapEditAngle(a - start))
    .filter((o) => o > cutTol && o < totalSweep - cutTol)
    .sort((a, b) => a - b);

  const uniq: number[] = [];
  for (const o of cutOffsets) {
    if (uniq.length === 0 || o - uniq[uniq.length - 1] > cutTol) {
      uniq.push(o);
    }
  }
  if (uniq.length === 0) return null;

  const stops = [0, ...uniq, totalSweep];
  let clickOff = wrapEditAngle(clickAngle - start);
  if (clickOff > totalSweep) {
    // Clamp to nearest end
    clickOff = clickOff - totalSweep < TWO_PI - clickOff ? totalSweep : 0;
  }

  let removeIdx = stops.length - 2;
  for (let i = 0; i < stops.length - 1; i++) {
    if (clickOff >= stops[i] - pickTol && clickOff <= stops[i + 1] + pickTol) {
      removeIdx = i;
      break;
    }
  }

  const left = removeIdx === 0 ? start : wrapEditAngle(start + stops[removeIdx]);
  const right = removeIdx === stops.length - 2 ? end : wrapEditAngle(start + stops[removeIdx + 1]);
  // Equal normalized endpoints mean a full circle to the rest of the kernel.
  if ((removeIdx > 0 && normalizeAngle(start) === normalizeAngle(left)) ||
      (removeIdx < stops.length - 2 && normalizeAngle(right) === normalizeAngle(end))) return null;
  if (removedOnly && normalizeAngle(left) === normalizeAngle(right)) return null;
  if (removedOnly) return [{
    center: arc.center, radius: arc.radius, clockwise: false,
    startAngle: left, endAngle: right,
  }];
  const out: Arc2D[] = [];
  if (removeIdx > 0) {
    out.push({
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: start,
      endAngle: left,
      clockwise: false,
    });
  }
  if (removeIdx < stops.length - 2) {
    out.push({
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: right,
      endAngle: end,
      clockwise: false,
    });
  }
  return out;
}

/**
 * Extend one end of a segment (`extendEnd === 1` extends p1 backward t<0, `2` extends p2 forward t>1)
 * to the nearest intersection parameter.
 */
export function extendSegmentByParams(
  seg: Segment2D,
  extendEnd: 1 | 2,
  candidateParams: readonly number[],
): Segment2D | null {
  if (extendEnd === 2) {
    const valid = candidateParams.filter((t) => t > 1 + 1e-5).sort((a, b) => a - b);
    if (valid.length === 0) return null;
    const t = valid[0];
    return {
      p1: { ...seg.p1 },
      p2: { x: seg.p1.x + (seg.p2.x - seg.p1.x) * t, y: seg.p1.y + (seg.p2.y - seg.p1.y) * t },
    };
  } else {
    const valid = candidateParams.filter((t) => t < -1e-5).sort((a, b) => b - a);
    if (valid.length === 0) return null;
    const t = valid[0];
    return {
      p1: { x: seg.p1.x + (seg.p2.x - seg.p1.x) * t, y: seg.p1.y + (seg.p2.y - seg.p1.y) * t },
      p2: { ...seg.p2 },
    };
  }
}

/**
 * Extend a CCW arc from either startAngle (backward CW) or endAngle (forward CCW)
 */
export function extendArcByAngles(
  arc: Arc2D,
  extendStart: boolean,
  candidateAngles: readonly number[],
): Arc2D | null {
  const start = wrapEditAngle(arc.startAngle);
  const end = wrapEditAngle(arc.endAngle);
  const ccwStart = arc.clockwise ? end : start;
  const ccwEnd = arc.clockwise ? start : end;
  const gap = wrapEditAngle(ccwStart - ccwEnd);
  const endTol = arcAngleTol(arc.radius);
  const gapTol = arcAngleTol(arc.radius, 1e-4);
  if (gap <= endTol + gapTol) return null;

  // For clockwise arcs, physical startAngle is ccwEnd and physical endAngle is ccwStart.
  const extendCcwStart = arc.clockwise ? !extendStart : extendStart;

  // Measure along the extension direction and leave the opposite end open.
  let bestOffset = gap - gapTol;
  let stop: number | undefined;
  for (const candidate of candidateAngles) {
    const angle = wrapEditAngle(candidate);
    const offset = wrapEditAngle(extendCcwStart ? ccwStart - angle : angle - ccwEnd);
    if (offset > endTol && offset < bestOffset) {
      bestOffset = offset;
      stop = angle;
    }
  }
  if (stop === undefined || normalizeAngle(stop) === normalizeAngle(extendStart ? end : start)) return null;

  return {
    center: { ...arc.center },
    radius: arc.radius,
    startAngle: extendStart ? stop : start,
    endAngle: extendStart ? end : stop,
    clockwise: Boolean(arc.clockwise),
  };
}

// ---------- HATCH PATTERN ENGINE (100% Custom Scanline Clipping!) ----------

import { isMaterial, materialRenderScale, MATERIAL_FAMILIES, type HatchLineFamily, type MaterialName } from './materialHatch';

export type HatchPatternName =
  | MaterialName
  | 'SOLID'
  | 'ANSI31'
  | 'ANSI32'
  | 'ANSI37'
  | 'CROSS'
  | 'NET'
  | 'DASH'
  | 'DOTS'
  | 'AR-BRICK'
  | 'AR-CONC'
  | 'HEX'
  | 'ZIGZAG'
  | 'GRASS';

export const HATCH_DEFINITIONS: Record<Exclude<HatchPatternName, 'SOLID'>, HatchLineFamily[]> = {
  ...MATERIAL_FAMILIES,
  ANSI31: [{ angleDeg: 45, spacing: 5 }],
  ANSI32: [
    { angleDeg: 45, spacing: 10 },
    { angleDeg: 45, spacing: 10, offsetY: 2.8 },
  ],
  ANSI37: [
    { angleDeg: 45, spacing: 5 },
    { angleDeg: 135, spacing: 5 },
  ],
  CROSS: [
    { angleDeg: 0, spacing: 6 },
    { angleDeg: 90, spacing: 6 },
  ],
  NET: [
    { angleDeg: 0, spacing: 4 },
    { angleDeg: 90, spacing: 4 },
  ],
  DASH: [{ angleDeg: 0, spacing: 5, dash: [4, 2.5] }],
  DOTS: [{ angleDeg: 0, spacing: 4, dash: [0.6, 3.4] }],
  'AR-BRICK': [
    { angleDeg: 0, spacing: 5 },
    { angleDeg: 90, spacing: 10, dash: [5, 5], offsetY: 0 },
    { angleDeg: 90, spacing: 10, dash: [5, 5], offsetX: 5, offsetY: 5 },
  ],
  'AR-CONC': [
    { angleDeg: 25, spacing: 9, dash: [1.5, 7.5] },
    { angleDeg: 110, spacing: 11, dash: [1.2, 9.8], offsetX: 3 },
    { angleDeg: 165, spacing: 13, dash: [2.0, 11], offsetY: 4 },
  ],
  HEX: [
    { angleDeg: 0, spacing: 8.66, dash: [5, 10] },
    { angleDeg: 60, spacing: 8.66, dash: [5, 10] },
    { angleDeg: 120, spacing: 8.66, dash: [5, 10] },
  ],
  ZIGZAG: [
    { angleDeg: 45, spacing: 7, dash: [4.95, 4.95] },
    { angleDeg: 135, spacing: 7, dash: [4.95, 4.95], offsetX: 3.5 },
  ],
  GRASS: [
    { angleDeg: 70, spacing: 10, dash: [3, 9] },
    { angleDeg: 110, spacing: 10, dash: [3, 9], offsetX: 2.2 },
  ],
};

export const HATCH_PATTERNS: HatchPatternName[] = ['SOLID', ...Object.keys(HATCH_DEFINITIONS) as HatchPatternName[]];
/** Default maximum scanlines per pattern family before uniform thinning kicks in (~2.5 px pitch at 600 px / ~1.1 mm on A3). */
export const HATCH_DEFAULT_MAX_LINES = 240;
/** Default maximum total segments across all families before uniform thinning kicks in (keeps large PDFs < ~250 KB). */
export const HATCH_DEFAULT_MAX_SEGMENTS = 6000;
/** Default maximum dash periods along a single scanline span so long thin strips never truncate mid-line. */
export const HATCH_MAX_PERIODS_PER_SPAN = 400;
/** Smallest supported positive hatch scale (supports inch drawings such as 1/25.4 ≈ 0.0394 without silent clamping). */
export const HATCH_MIN_SCALE = 1e-4;

export interface HatchDensityInfo {
  /** Sanitized user scale (>= HATCH_MIN_SCALE). */
  userScale: number;
  /** Uniform thinning multiplier (>= 1) applied identically to spacing, dashes, and family offsets. */
  thinFactor: number;
  /** Effective display/export scale (`userScale * thinFactor`); `userScale` on the entity itself is never modified. */
  effectiveScale: number;
  /** True when the requested scale exceeded the density budget and uniform thinning is active. */
  isThinned: boolean;
  /** Next clean CAD scale (1–2–2.5–5–10 ladder) at or above `effectiveScale` that fits the area without thinning. */
  suggestedScale: number;
}

/** Round `value` up to a clean CAD scale on the 1–2–2.5–5–10 decade ladder. */
export function ceilNiceHatchScale(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  const norm = value / base;
  const steps = [1, 2, 2.5, 5, 10];
  const step = steps.find((st) => norm <= st * (1 + 1e-9)) ?? 10;
  return Number((step * base).toPrecision(6));
}

/** Format a hatch scale cleanly for user-facing messages (no floating-point noise). */
export function formatHatchScale(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return '1';
  const rounded = Number(scale.toPrecision(4));
  return String(rounded);
}

/**
 * Compute uniform thinning parameters for a built-in hatch pattern over `loops`.
 * Zero-allocation fast path used by both `generateHatchSegments`, `canvasRenderer`, and `HATCH` creation hints.
 */
export function analyzeHatchDensity(
  loops: readonly (readonly Point2D[])[],
  pattern: HatchPatternName,
  userAngleDeg = 0,
  userScale = 1,
  maxLinesPerFamily = HATCH_DEFAULT_MAX_LINES,
  maxSegments?: number,
): HatchDensityInfo {
  const s = Math.max(HATCH_MIN_SCALE, Number.isFinite(userScale) && userScale > 0 ? userScale : 1);
  if (pattern === 'SOLID' || isMaterial(pattern) || loops.length === 0) {
    return { userScale: s, thinFactor: 1, effectiveScale: s, isThinned: false, suggestedScale: s };
  }
  const defs = Object.prototype.hasOwnProperty.call(HATCH_DEFINITIONS, pattern)
    ? HATCH_DEFINITIONS[pattern]
    : HATCH_DEFINITIONS.ANSI31;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let ptCount = 0;
  let absAreaSum = 0;
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const len = loop.length;
    ptCount += len;
    if (len >= 3) absAreaSum += Math.abs(polygonSignedArea(loop));
    for (let pi = 0; pi < len; pi++) {
      const p = loop[pi];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (ptCount < 3 || !Number.isFinite(minX)) {
    return { userScale: s, thinFactor: 1, effectiveScale: s, isThinned: false, suggestedScale: s };
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < EPS) {
    return { userScale: s, thinFactor: 1, effectiveScale: s, isThinned: false, suggestedScale: s };
  }

  const maxLines = Math.max(1, maxLinesPerFamily);
  const maxSegs =
    maxSegments ??
    (maxLines >= HATCH_DEFAULT_MAX_LINES
      ? HATCH_DEFAULT_MAX_SEGMENTS
      : Math.max(400, Math.round(HATCH_DEFAULT_MAX_SEGMENTS * (maxLines / HATCH_DEFAULT_MAX_LINES))));
  const maxPeriods = Math.max(HATCH_MAX_PERIODS_PER_SPAN, maxLines);

  let m = 1;
  let solidAt1 = 0;
  let dashedAt1 = 0;

  for (let fi = 0; fi < defs.length; fi++) {
    const fam = defs[fi];
    const baseSpacing = fam.spacing * s;
    if (baseSpacing < EPS) continue;

    const theta = (fam.angleDeg + userAngleDeg) * DEG2RAD;
    const cos = Math.cos(-theta);
    const sin = Math.sin(-theta);
    let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
    for (let li = 0; li < loops.length; li++) {
      const loop = loops[li];
      for (let pi = 0; pi < loop.length; pi++) {
        const dx = loop[pi].x - cx;
        const dy = loop[pi].y - cy;
        const rx = dx * cos - dy * sin;
        const ry = dx * sin + dy * cos;
        if (rx < rMinX) rMinX = rx;
        if (rx > rMaxX) rMaxX = rx;
        if (ry < rMinY) rMinY = ry;
        if (ry > rMaxY) rMaxY = ry;
      }
    }
    const spanX = rMaxX - rMinX;
    const spanY = rMaxY - rMinY;
    const linesAt1 = spanY / baseSpacing;
    const mLines = linesAt1 / maxLines;
    if (mLines > m) m = mLines;

    if (!fam.dash || fam.dash.length < 2) {
      solidAt1 += linesAt1;
    } else {
      let basePeriod = 0;
      for (let di = 0; di < fam.dash.length; di++) basePeriod += Math.abs(fam.dash[di]) * s;
      if (basePeriod < EPS) continue;
      const mSpan = spanX / (basePeriod * maxPeriods);
      if (mSpan > m) m = mSpan;
      const dashesPerPeriod = Math.ceil(fam.dash.length / 2);
      const areaEff = Math.min(spanX * spanY, Math.max(absAreaSum, spanX * baseSpacing));
      dashedAt1 += (areaEff / (baseSpacing * basePeriod)) * dashesPerPeriod;
    }
  }

  if (solidAt1 + dashedAt1 > maxSegs) {
    let mBudget = 1;
    if (dashedAt1 <= 0) {
      mBudget = solidAt1 / maxSegs;
    } else {
      const disc = solidAt1 * solidAt1 + 4 * dashedAt1 * maxSegs;
      const u = (-solidAt1 + Math.sqrt(disc)) / (2 * dashedAt1);
      if (u > 0) mBudget = 1 / u;
    }
    if (mBudget > m) m = mBudget;
  }

  const isThinned = m > 1 + 1e-6;
  const thinFactor = isThinned ? m : 1;
  const effectiveScale = isThinned ? s * thinFactor : s;
  const suggestedScale = isThinned ? ceilNiceHatchScale(effectiveScale) : s;
  return { userScale: s, thinFactor, effectiveScale, isThinned, suggestedScale };
}

/**
 * Clip hatch pattern lines inside an arbitrary set of closed polygons (even-odd rule supports islands/holes!).
 * When the requested scale is too dense for the area, all families, spacings, dashes, and offsets are
 * thinned uniformly by a single factor so the pattern stays recognizable and covers 100% of the area.
 */
export function generateHatchSegments(
  loops: readonly (readonly Point2D[])[],
  pattern: HatchPatternName,
  userAngleDeg = 0,
  userScale = 1,
  maxLinesPerFamily = isMaterial(pattern) ? 600 : HATCH_DEFAULT_MAX_LINES,
  maxSegments?: number,
): Segment2D[] {
  if (pattern === 'SOLID' || loops.length === 0) return [];
  const defs = Object.prototype.hasOwnProperty.call(HATCH_DEFINITIONS, pattern)
    ? HATCH_DEFINITIONS[pattern]
    : HATCH_DEFINITIONS.ANSI31;

  const allPts: Point2D[] = [];
  for (const loop of loops) {
    for (const p of loop) allPts.push(p);
  }
  if (allPts.length < 3) return [];
  const bb = bboxFromPoints(allPts);
  const center = { x: (bb.minX + bb.maxX) * 0.5, y: (bb.minY + bb.maxY) * 0.5 };
  const diag = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
  if (diag < EPS) return [];

  const s = isMaterial(pattern)
    ? materialRenderScale(pattern, bb.maxX - bb.minX, bb.maxY - bb.minY, userScale, maxLinesPerFamily)
    : analyzeHatchDensity(loops, pattern, userAngleDeg, userScale, maxLinesPerFamily, maxSegments).effectiveScale;
  const out: Segment2D[] = [];

  for (const fam of defs) {
    const theta = (fam.angleDeg + userAngleDeg) * DEG2RAD;
    const spacing = fam.spacing * s;
    if (spacing < EPS) continue;
    const ox = (fam.offsetX ?? 0) * s;
    const oy = (fam.offsetY ?? 0) * s;

    // Rotate polygon vertices into hatch-local space where hatch lines are horizontal (y = const)
    const rotLoops = loops.map((loop) =>
      loop.map((p) => {
        const q = rotatePoint(p, center, -theta);
        return { x: q.x - center.x - ox, y: q.y - center.y - oy };
      }),
    );

    let minY = Infinity, maxY = -Infinity;
    for (const rl of rotLoops) {
      for (const p of rl) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }

    const startK = Math.floor(minY / spacing);
    const endK = Math.ceil(maxY / spacing);
    const dash = fam.dash?.map((v) => v * s);
    const shift = (fam.shift ?? 0) * s;
    const period = dash?.reduce((acc, v) => acc + v, 0) ?? 0;
    const cos = Math.cos(theta), sin = Math.sin(theta);

    for (let k = startK; k <= endK; k++) {
      const y = k * spacing;
      const xs: number[] = [];

      // Collect scanline intersections across all loops
      for (const rl of rotLoops) {
        const m = rl.length;
        for (let i = 0; i < m; i++) {
          const a = rl[i];
          const b = rl[(i + 1) % m];
          if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
            const t = (y - a.y) / (b.y - a.y);
            xs.push(a.x + t * (b.x - a.x));
          }
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);

      for (let i = 0; i + 1 < xs.length; i += 2) {
        const x1 = xs[i];
        const x2 = xs[i + 1];
        if (x2 - x1 < EPS) continue;

        if (!dash || dash.length < 2) {
          const w1 = rotatePoint({ x: x1 + center.x + ox, y: y + center.y + oy }, center, theta);
          const w2 = rotatePoint({ x: x2 + center.x + ox, y: y + center.y + oy }, center, theta);
          out.push({ p1: w1, p2: w2 });
        } else {
          const phase = k * shift;
          if (!Number.isFinite(period) || period < EPS) continue;
          let cur = Math.floor((x1 - phase) / period) * period + phase;
          const maxIters = Math.ceil((x2 - x1) / period) + 4;
          let iter = 0;
          while (cur < x2 && iter++ < maxIters) {
            let subX = cur;
            for (let dIdx = 0; dIdx < dash.length; dIdx += 2) {
              const segStart = Math.max(x1, subX);
              const segEnd = Math.min(x2, subX + dash[dIdx]);
              if (segEnd > segStart + EPS) {
                const bx = center.x - (y + oy) * sin, by = center.y + (y + oy) * cos;
                out.push({
                  p1: { x: bx + (segStart + ox) * cos, y: by + (segStart + ox) * sin },
                  p2: { x: bx + (segEnd + ox) * cos, y: by + (segEnd + ox) * sin },
                });
              }
              subX += dash[dIdx] + (dash[dIdx + 1] ?? 0);
            }
            const nextCur = cur + period;
            if (nextCur <= cur) break;
            cur = nextCur;
          }
        }
      }
    }
  }

  return out;
}

/** Generate revision cloud arcs along a closed/open polygon path */
export function generateRevCloudVertices(points: readonly Point2D[], arcChord = 15, closed = true): PolylineVertex[] {
  if (points.length < 2) return [];
  const out: PolylineVertex[] = [];
  const count = closed ? points.length : points.length - 1;
  const bulge = 0.52; // classic puffy revision cloud arc
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const d = dist(a, b);
    const steps = Math.max(1, Math.round(d / Math.max(1, arcChord)));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        bulge,
      });
    }
  }
  if (!closed) {
    const last = points[points.length - 1];
    out.push({ x: last.x, y: last.y, bulge: 0 });
  }
  return out;
}

export function crossSign(a: Point2D, b: Point2D, c: Point2D): number {
  return cross(sub(b, a), sub(c, a));
}

export function polar(origin: Point2D, r: number, a: number): Point2D {
  return polarPoint(origin, r, a);
}
