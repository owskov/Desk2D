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
import { intersectCircleCircle, intersectInfiniteLineCircle, intersectInfiniteLines } from './intersections';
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
  let clickOff = arcSweepCCW(aStart, clickArcAngle);
  if (clickOff > origSweep) {
    clickOff = clickOff - origSweep < TWO_PI - clickOff ? origSweep : 0;
  }
  const tanOff = arcSweepCCW(aStart, tAng);
  const tanOnArc = isAngleOnArc(tAng, aStart, aEnd, false, 1e-5);
  if (tanOnArc) {
    if (tanOff < 1e-5) {
      if (origSweep < 1e-5) return null;
      return { center: { ...arc.center }, radius: arc.radius, startAngle: tAng, endAngle: aEnd, clockwise: false };
    }
    if (arcSweepCCW(tAng, aEnd) < 1e-5) {
      if (origSweep < 1e-5) return null;
      return { center: { ...arc.center }, radius: arc.radius, startAngle: aStart, endAngle: tAng, clockwise: false };
    }
    if (clickOff <= tanOff) {
      if (arcSweepCCW(aStart, tAng) < 1e-5) return null;
      return { center: { ...arc.center }, radius: arc.radius, startAngle: aStart, endAngle: tAng, clockwise: false };
    }
    if (arcSweepCCW(tAng, aEnd) < 1e-5) return null;
    return { center: { ...arc.center }, radius: arc.radius, startAngle: tAng, endAngle: aEnd, clockwise: false };
  }
  // Tangent lies outside current arc span — extend the closer arc endpoint to tAng
  const extEnd = arcSweepCCW(aEnd, tAng);
  const extStart = arcSweepCCW(tAng, aStart);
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

/**
 * Mitered parallel offset of an open or closed polyline (supporting both straight segments and true
 * concentric bulge-arc segments, with UTM-safe orientation checks).
 * Determines inward/outward side from `sidePoint` relative to the closest edge/arc.
 */
export function offsetPolyline(
  vertices: readonly PolylineVertex[],
  closed: boolean,
  distance: number,
  sidePoint: Point2D,
): PolylineVertex[] | null {
  const n = vertices.length;
  if (n < 2) return null;
  const absDist = Math.abs(distance);
  if (absDist < EPS) {
    return vertices.map((v) => ({ ...v }));
  }
  const edgeCount = closed ? n : n - 1;

  // Find closest edge (or bulge arc) to sidePoint to determine offset sign (+1 = left normal, -1 = right normal)
  let bestDist = Infinity;
  let bestSign = 1;
  let hasBulge = false;
  for (let i = 0; i < edgeCount; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const arc = a.bulge && Math.abs(a.bulge) >= 1e-7 ? bulgeToArc(a, b, a.bulge) : null;
    if (arc) {
      hasBulge = true;
      const cp = closestPointOnArc(sidePoint, arc);
      if (cp.dist < bestDist) {
        bestDist = cp.dist;
        const rSide = dist(sidePoint, arc.center);
        // CCW arc (bulge > 0): center lies to the left (+1); CW arc (bulge < 0): center lies to the right (-1)
        bestSign = a.bulge! > 0 ? (rSide <= arc.radius ? 1 : -1) : rSide >= arc.radius ? 1 : -1;
      }
    } else {
      const proj = projectPointOnLine(sidePoint, a, b);
      const t = Math.max(0, Math.min(1, proj.t));
      const cp = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const d = dist(sidePoint, cp);
      if (d < bestDist) {
        bestDist = d;
        const sd = signedDistPointToLine(sidePoint, a, b);
        bestSign = sd >= 0 ? 1 : -1;
      }
    }
  }

  const off = bestSign * absDist;

  // Fast exact path for purely straight polylines (no bulge arcs).
  // Note: checks inverted edges and area-sign flips; non-adjacent global self-intersection
  // trimming (e.g. inward offset through a narrow neck) is intentionally out of v1 scope.
  if (!hasBulge) {
    interface StraightOffsetEdge extends Segment2D {
      origA: Point2D;
      origB: Point2D;
      dir: Point2D;
    }
    const offsetEdges: StraightOffsetEdge[] = [];
    for (let i = 0; i < edgeCount; i++) {
      const a = vertices[i];
      const b = vertices[(i + 1) % n];
      if (dist(a, b) <= EPS) continue;
      const dir = norm(sub(b, a));
      const nrm = perp(dir);
      const delta = scale(nrm, off);
      offsetEdges.push({ p1: add(a, delta), p2: add(b, delta), origA: a, origB: b, dir });
    }

    const m = offsetEdges.length;
    if (m === 0 || (closed && m < 3)) return null;

    const joinStraightEdges = (prevEdge: StraightOffsetEdge, currEdge: StraightOffsetEdge): Point2D | null => {
      const hit = intersectInfiniteLines(prevEdge.p1, prevEdge.p2, currEdge.p1, currEdge.p2);
      if (hit) return hit.point;
      // Only collinear edges continuing in the same direction (dot > 0) share their displaced join point
      const cross = prevEdge.dir.x * currEdge.dir.y - prevEdge.dir.y * currEdge.dir.x;
      const dot = prevEdge.dir.x * currEdge.dir.x + prevEdge.dir.y * currEdge.dir.y;
      if (Math.abs(cross) <= 1e-9 && dot > 0) {
        return {
          x: (prevEdge.p2.x + currEdge.p1.x) * 0.5,
          y: (prevEdge.p2.y + currEdge.p1.y) * 0.5,
        };
      }
      return null;
    };

    const out: PolylineVertex[] = [];
    if (closed) {
      for (let i = 0; i < m; i++) {
        const jp = joinStraightEdges(offsetEdges[(i - 1 + m) % m], offsetEdges[i]);
        if (!jp) return null;
        out.push({ x: jp.x, y: jp.y, bulge: 0 });
      }
    } else {
      out.push({ x: offsetEdges[0].p1.x, y: offsetEdges[0].p1.y, bulge: 0 });
      for (let i = 1; i < m; i++) {
        const jp = joinStraightEdges(offsetEdges[i - 1], offsetEdges[i]);
        if (!jp) return null;
        out.push({ x: jp.x, y: jp.y, bulge: 0 });
      }
      const last = offsetEdges[m - 1];
      out.push({ x: last.p2.x, y: last.p2.y });
    }

    const outCount = out.length;
    for (let i = 0; i < m; i++) {
      const edge = offsetEdges[i];
      const na = out[i];
      const nb = out[(i + 1) % outCount];
      const odx = edge.origB.x - edge.origA.x;
      const ody = edge.origB.y - edge.origA.y;
      const oldLen = Math.hypot(odx, ody);
      const ndx = nb.x - na.x;
      const ndy = nb.y - na.y;
      const newLen = Math.hypot(ndx, ndy);
      if (newLen <= EPS || odx * ndx + ody * ndy <= 1e-9 * oldLen * newLen) {
        return null;
      }
    }
    if (closed && m >= 3) {
      const origArea = polygonSignedArea(vertices);
      const newArea = polygonSignedArea(out);
      if (
        Math.abs(origArea) > EPS * EPS &&
        (origArea * newArea <= 0 || Math.abs(newArea) <= Math.abs(origArea) * 1e-12)
      ) {
        return null;
      }
    }
    return out;
  }

  // Exact geometric offset for polylines with bulge arcs (concentric offset circles + analytic line/arc joins)
  type OffsetPiece =
    | {
        kind: 'line';
        p1: Point2D;
        p2: Point2D;
        origA: Point2D;
        origB: Point2D;
        endPt: Point2D;
        startPt: Point2D;
      }
    | {
        kind: 'arc';
        center: Point2D;
        radius: number;
        clockwise: boolean;
        origStartAngle: number;
        origEndAngle: number;
        origSweep: number;
        origA: Point2D;
        origB: Point2D;
        startPt: Point2D;
        endPt: Point2D;
      };

  const pieces: OffsetPiece[] = [];
  for (let i = 0; i < edgeCount; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    if (dist(a, b) <= EPS) continue;
    const arc = a.bulge && Math.abs(a.bulge) >= 1e-7 ? bulgeToArc(a, b, a.bulge) : null;
    if (arc) {
      const newR = a.bulge! > 0 ? arc.radius - off : arc.radius + off;
      if (newR <= 1e-6) {
        // For open polylines, collapsing the start or end arc would silently truncate the geometry
        if (!closed && (i === 0 || i === edgeCount - 1)) {
          return null;
        }
        // Interior fillet arc collapsed to a point: drop it so adjacent offset edges miter cleanly
        continue;
      }
      const startPt = polarPoint(arc.center, newR, arc.startAngle);
      const endPt = polarPoint(arc.center, newR, arc.endAngle);
      const origSweep = arc.clockwise
        ? arcSweepCCW(arc.endAngle, arc.startAngle)
        : arcSweepCCW(arc.startAngle, arc.endAngle);
      pieces.push({
        kind: 'arc',
        center: arc.center,
        radius: newR,
        clockwise: !!arc.clockwise,
        origStartAngle: arc.startAngle,
        origEndAngle: arc.endAngle,
        origSweep,
        origA: a,
        origB: b,
        startPt,
        endPt,
      });
    } else {
      const dir = norm(sub(b, a));
      const nrm = perp(dir);
      const delta = scale(nrm, off);
      const p1 = add(a, delta);
      const p2 = add(b, delta);
      pieces.push({
        kind: 'line',
        p1,
        p2,
        origA: a,
        origB: b,
        startPt: p1,
        endPt: p2,
      });
    }
  }

  const m = pieces.length;
  if (m === 0 || (closed && m < 2)) return null;

  const joinPieces = (prev: OffsetPiece, curr: OffsetPiece): Point2D | null => {
    const hint: Point2D = {
      x: (prev.endPt.x + curr.startPt.x) * 0.5,
      y: (prev.endPt.y + curr.startPt.y) * 0.5,
    };
    // Tangent continuity shortcut: when displaced endpoints already coincide, avoid grazing intersection jitter
    if (dist(prev.endPt, curr.startPt) <= 1e-5 * Math.max(1, absDist)) {
      return hint;
    }
    if (prev.kind === 'line' && curr.kind === 'line') {
      const hit = intersectInfiniteLines(prev.p1, prev.p2, curr.p1, curr.p2);
      return hit ? hit.point : null;
    }
    if (prev.kind === 'line' && curr.kind === 'arc') {
      const hits = intersectInfiniteLineCircle(prev.p1, prev.p2, { center: curr.center, radius: curr.radius });
      if (hits.length > 0) {
        hits.sort((u, v) => dist(u.point, hint) - dist(v.point, hint));
        return hits[0].point;
      }
      return null;
    }
    if (prev.kind === 'arc' && curr.kind === 'line') {
      const hits = intersectInfiniteLineCircle(curr.p1, curr.p2, { center: prev.center, radius: prev.radius });
      if (hits.length > 0) {
        hits.sort((u, v) => dist(u.point, hint) - dist(v.point, hint));
        return hits[0].point;
      }
      return null;
    }
    // Both arcs
    if (prev.kind === 'arc' && curr.kind === 'arc') {
      const hits = intersectCircleCircle(
        { center: prev.center, radius: prev.radius },
        { center: curr.center, radius: curr.radius },
      );
      if (hits.length > 0) {
        hits.sort((u, v) => dist(u, hint) - dist(v, hint));
        return hits[0];
      }
      return null;
    }
    return null;
  };

  const out: PolylineVertex[] = [];
  if (closed) {
    for (let i = 0; i < m; i++) {
      const jp = joinPieces(pieces[(i - 1 + m) % m], pieces[i]);
      if (!jp) return null;
      out.push({ x: jp.x, y: jp.y, bulge: 0 });
    }
  } else {
    out.push({ x: pieces[0].startPt.x, y: pieces[0].startPt.y, bulge: 0 });
    for (let i = 1; i < m; i++) {
      const jp = joinPieces(pieces[i - 1], pieces[i]);
      if (!jp) return null;
      out.push({ x: jp.x, y: jp.y, bulge: 0 });
    }
    out.push({ x: pieces[m - 1].endPt.x, y: pieces[m - 1].endPt.y });
  }

  // Recompute exact arc bulges and verify no segment inverted or collapsed
  const outCount = out.length;
  for (let i = 0; i < m; i++) {
    const pc = pieces[i];
    const na = out[i];
    const nb = out[(i + 1) % outCount];
    if (pc.kind === 'line') {
      const odx = pc.origB.x - pc.origA.x;
      const ody = pc.origB.y - pc.origA.y;
      const oldLen = Math.hypot(odx, ody);
      const ndx = nb.x - na.x;
      const ndy = nb.y - na.y;
      const newLen = Math.hypot(ndx, ndy);
      if (newLen <= EPS || odx * ndx + ody * ndy <= 1e-9 * oldLen * newLen) {
        return null;
      }
      out[i].bulge = 0;
    } else {
      if (dist(na, nb) <= EPS) return null;
      const sa = normalizeAngle(angleBetweenPoints(pc.center, na));
      const ea = normalizeAngle(angleBetweenPoints(pc.center, nb));
      const sweep = pc.clockwise ? arcSweepCCW(ea, sa) : arcSweepCCW(sa, ea);
      if (sweep <= 1e-6 || sweep >= TWO_PI - 1e-6) {
        return null;
      }
      // Verify endpoints did not cross past each other and wrap onto the complementary arc (valid for any sweep 0..360°)
      const origDir = pc.clockwise ? -1 : 1;
      const origMid = normalizeAngle(pc.origStartAngle + origDir * pc.origSweep * 0.5);
      const newMid = normalizeAngle(sa + origDir * sweep * 0.5);
      if (Math.abs(normalizeAngleSigned(newMid - origMid)) >= Math.PI * 0.75) {
        return null;
      }
      out[i].bulge = arcToBulge(sa, ea, pc.clockwise);
    }
  }

  if (closed) {
    const origArea = polygonSignedArea(samplePolyline(vertices, true));
    const newArea = polygonSignedArea(samplePolyline(out, true));
    if (
      Math.abs(origArea) > EPS * EPS &&
      (origArea * newArea <= 0 || Math.abs(newArea) <= Math.abs(origArea) * 1e-12)
    ) {
      return null;
    }
  }

  return out;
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

/**
 * Trim an Arc (CCW) using intersection angles along its sweep.
 */
export function trimArcByAngles(
  arc: Arc2D,
  cutAngles: readonly number[],
  clickAngle: number,
): Arc2D[] | null {
  // Normalize to CCW representation
  const start = arc.clockwise ? normalizeAngle(arc.endAngle) : normalizeAngle(arc.startAngle);
  const end = arc.clockwise ? normalizeAngle(arc.startAngle) : normalizeAngle(arc.endAngle);
  const totalSweep = arcSweepCCW(start, end);

  const cutOffsets = cutAngles
    .map((a) => normalizeAngle(normalizeAngle(a) - start))
    .filter((o) => o > 1e-5 && o < totalSweep - 1e-5)
    .sort((a, b) => a - b);

  const uniq: number[] = [];
  for (const o of cutOffsets) {
    if (uniq.length === 0 || o - uniq[uniq.length - 1] > 1e-5) {
      uniq.push(o);
    }
  }
  if (uniq.length === 0) return null;

  const stops = [0, ...uniq, totalSweep];
  let clickOff = normalizeAngle(normalizeAngle(clickAngle) - start);
  if (clickOff > totalSweep) {
    // Clamp to nearest end
    clickOff = clickOff - totalSweep < TWO_PI - clickOff ? totalSweep : 0;
  }

  let removeIdx = stops.length - 2;
  for (let i = 0; i < stops.length - 1; i++) {
    if (clickOff >= stops[i] - 1e-6 && clickOff <= stops[i + 1] + 1e-6) {
      removeIdx = i;
      break;
    }
  }

  const out: Arc2D[] = [];
  if (removeIdx > 0) {
    out.push({
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: normalizeAngle(start),
      endAngle: normalizeAngle(start + stops[removeIdx]),
      clockwise: false,
    });
  }
  if (removeIdx < stops.length - 2) {
    out.push({
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: normalizeAngle(start + stops[removeIdx + 1]),
      endAngle: normalizeAngle(start + totalSweep),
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
  const ccwStart = arc.clockwise ? normalizeAngle(arc.endAngle) : normalizeAngle(arc.startAngle);
  const ccwEnd = arc.clockwise ? normalizeAngle(arc.startAngle) : normalizeAngle(arc.endAngle);
  const sweep = arcSweepCCW(ccwStart, ccwEnd);
  const gap = TWO_PI - sweep;
  if (gap < 1e-4) return null;

  // For clockwise arcs, physical startAngle is ccwEnd and physical endAngle is ccwStart.
  const extendCcwStart = arc.clockwise ? !extendStart : extendStart;

  let newCcwStart = ccwStart;
  let newCcwEnd = ccwEnd;
  if (!extendCcwStart) {
    // Extend ccwEnd forward CCW into the gap
    const offsets = candidateAngles
      .map((a) => normalizeAngle(normalizeAngle(a) - ccwEnd))
      .filter((o) => o > 1e-5 && o < gap - 1e-4)
      .sort((a, b) => a - b);
    if (offsets.length === 0) return null;
    newCcwEnd = normalizeAngle(ccwEnd + offsets[0]);
  } else {
    // Extend ccwStart backward CW into the gap
    const offsets = candidateAngles
      .map((a) => normalizeAngle(ccwStart - normalizeAngle(a)))
      .filter((o) => o > 1e-5 && o < gap - 1e-4)
      .sort((a, b) => a - b);
    if (offsets.length === 0) return null;
    newCcwStart = normalizeAngle(ccwStart - offsets[0]);
  }

  return {
    center: { ...arc.center },
    radius: arc.radius,
    startAngle: arc.clockwise ? newCcwEnd : newCcwStart,
    endAngle: arc.clockwise ? newCcwStart : newCcwEnd,
    clockwise: Boolean(arc.clockwise),
  };
}

// ---------- HATCH PATTERN ENGINE (100% Custom Scanline Clipping!) ----------

export type HatchPatternName =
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

interface HatchLineFamily {
  angleDeg: number;
  spacing: number;
  offsetX?: number;
  offsetY?: number;
  dash?: number[]; // [dashLen, gapLen, ...]
}

export const HATCH_DEFINITIONS: Record<Exclude<HatchPatternName, 'SOLID'>, HatchLineFamily[]> = {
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

/**
 * Clip hatch pattern lines inside an arbitrary set of closed polygons (even-odd rule supports islands/holes!).
 */
export function generateHatchSegments(
  loops: readonly (readonly Point2D[])[],
  pattern: HatchPatternName,
  userAngleDeg = 0,
  userScale = 1,
  maxLinesPerFamily = 600,
): Segment2D[] {
  if (pattern === 'SOLID' || loops.length === 0) return [];
  const defs = Object.prototype.hasOwnProperty.call(HATCH_DEFINITIONS, pattern)
    ? HATCH_DEFINITIONS[pattern]
    : HATCH_DEFINITIONS.ANSI31;
  const s = Math.max(0.05, userScale);

  const allPts: Point2D[] = [];
  for (const loop of loops) {
    for (const p of loop) allPts.push(p);
  }
  if (allPts.length < 3) return [];
  const bb = bboxFromPoints(allPts);
  const center = { x: (bb.minX + bb.maxX) * 0.5, y: (bb.minY + bb.maxY) * 0.5 };
  const diag = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
  if (diag < EPS) return [];

  const out: Segment2D[] = [];

  for (const fam of defs) {
    const theta = (fam.angleDeg + userAngleDeg) * DEG2RAD;
    const spacing = Math.max(diag / maxLinesPerFamily, fam.spacing * s);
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
          const period = dash.reduce((acc, v) => acc + v, 0);
          if (period < EPS) continue;
          let cur = Math.floor(x1 / period) * period;
          let safety = 0;
          while (cur < x2 && safety++ < 2000) {
            let subX = cur;
            for (let dIdx = 0; dIdx < dash.length; dIdx += 2) {
              const segStart = Math.max(x1, subX);
              const segEnd = Math.min(x2, subX + dash[dIdx]);
              if (segEnd > segStart + EPS) {
                const w1 = rotatePoint({ x: segStart + center.x + ox, y: y + center.y + oy }, center, theta);
                const w2 = rotatePoint({ x: segEnd + center.x + ox, y: y + center.y + oy }, center, theta);
                out.push({ p1: w1, p2: w2 });
              }
              subX += dash[dIdx] + (dash[dIdx + 1] ?? 0);
            }
            cur += period;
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
