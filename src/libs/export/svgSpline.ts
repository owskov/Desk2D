import type { BBox, Point2D } from '@geom/types';
import { dist, distPointToSegment } from '@geom/vec';
import { splineToNurbs, type NurbsData, type SplineGeomInput } from '@geom/splineOps';

type Control = Point2D & { w: number };

function mix(a: Control, b: Control, t: number): Control {
  if (t === 0) return a;
  if (t === 1) return b;
  const w = a.w === b.w ? a.w : (1 - t) * a.w + t * b.w;
  const s = t * b.w / w;
  return { x: (1 - s) * a.x + s * b.x, y: (1 - s) * a.y + s * b.y, w };
}

// Evaluate the B-spline blossom at p-j left and j right knots for Bézier control j.
// Work on one nonempty span at a time, including periodic ends and repeated knots.
function bezierSpan({ degree: p, knots: k, points, weights }: NurbsData, i: number): Control[] {
  const local = points.slice(i - p, i + 1).map((v, j) => ({ ...v, w: weights[i - p + j] }));
  if (k[i - p + 1] === k[i] && k[i + p] === k[i + 1]) return local;
  return local.map((_, j) => {
    const row = local.slice();
    for (let r = 1; r <= p; r++) {
      const u = r <= p - j ? k[i] : k[i + 1];
      for (let s = p; s >= r; s--) {
        const left = k[i - p + s];
        row[s] = mix(row[s - 1], row[s], (u - left) / (k[i + s + 1 - r] - left));
      }
    }
    return row[p];
  });
}

function bisect(span: Control[]): [Control[], Control[]] {
  const row = span.slice();
  const left = [row[0]], right = [row[row.length - 1]];
  for (let n = row.length - 1; n > 0; n--) {
    for (let j = 0; j < n; j++) row[j] = mix(row[j], row[j + 1], 0.5);
    left.push(row[0]);
    right.push(row[n - 1]);
  }
  return [left, right.reverse()];
}

// Normalize the end weights to 1 (a reparameterization). For a circle the
// middle weight is cos(half the sweep), fixing the intersection of the tangents.
// Check the actual displacement in drawing units, including rounded DXF weights.
function circularArc([a, b, c]: Control[], tolerance: number, fmt: (n: number) => string): string | null {
  const w = b.w / Math.sqrt(a.w) / Math.sqrt(c.w);
  if (!(w > 0.01 && w < 0.99999)) return null;
  const dx = c.x - a.x, dy = c.y - a.y;
  const turn = (b.x - a.x) * dy - (b.y - a.y) * dx;
  if (!turn) return null;
  const sin = Math.sqrt(1 - w * w);
  const k = Math.sign(turn) * sin / (2 * w);
  const target = { x: a.x + dx / 2 + k * dy, y: a.y + dy / 2 - k * dx };
  // Positive basis functions bound every point's displacement by the handle's.
  if (dist(b, target) > tolerance * 0.01) return null;
  const r = fmt(Math.hypot(dx, dy) / (2 * sin));
  return `A ${r} ${r} 0 0 ${turn > 0 ? 0 : 1}`;
}

export function svgSplinePath(
  spline: SplineGeomInput, mmPerUnit: number, fmt: (n: number) => string, frame?: BBox,
): string {
  // A two-point fit spline is a segment even when its closed flag is set.
  const data = splineToNurbs(spline.points.length === 2 ? { ...spline, closed: false } : spline);
  if (!data) throw new Error('Cannot export invalid spline to SVG.');
  const { nurbs } = data;
  const { degree, knots, points } = nurbs;
  const tolerance = 0.002 / mmPerUnit;
  const xy = (v: Point2D) => `${fmt(v.x)} ${fmt(-v.y)}`;
  const commands: string[] = [];

  // The drawing extent is sampled. Expand it only where a span can escape it,
  // tightening the convex hull first so control handles do not enlarge a cut sheet.
  function include(v: Control) {
    if (!frame) return;
    frame.minX = Math.min(frame.minX, v.x);
    frame.maxX = Math.max(frame.maxX, v.x);
    frame.minY = Math.min(frame.minY, v.y);
    frame.maxY = Math.max(frame.maxY, v.y);
  }
  function visit(span: Control[], flatten: boolean, depth = 0) {
    const a = span[0], end = span[degree];
    include(a);
    include(end);
    if (!flatten && (!frame || span.every(v => v.x >= frame.minX && v.x <= frame.maxX &&
        v.y >= frame.minY && v.y <= frame.maxY))) return;
    // With positive weights the entire span is inside its control hull. Distance
    // to the finite chord bounds even loops and inflections missed by midpoint tests.
    if (span.every(v => distPointToSegment(v, a, end) <= tolerance)) {
      if (flatten) commands.push('L ' + xy(end));
      else span.forEach(include);
      return;
    }
    if (depth >= 48 || commands.length >= 250000) throw new Error('SVG spline subdivision limit exceeded.');
    const [left, right] = bisect(span);
    visit(left, flatten, depth + 1);
    visit(right, flatten, depth + 1);
  }

  for (let i = degree; i < points.length; i++) {
    if (knots[i] === knots[i + 1]) continue;
    const span = bezierSpan(nurbs, i);
    // Full multiplicity breaks continuity. Never cut a bridge across a gap.
    if (!commands.length || knots[i - degree] === knots[i]) commands.push('M ' + xy(span[0]));
    const polynomial = span.every(v => v.w === span[0].w);
    if (degree === 1 || (polynomial && degree <= 3)) {
      commands.push(['', 'L ', 'Q ', 'C '][degree] + span.slice(1).map(xy).join(' '));
      visit(span, false);
    } else {
      const arc = degree === 2 && circularArc(span, tolerance, fmt);
      if (arc) commands.push(arc + ' ' + xy(span[2]));
      visit(span, !arc);
    }
  }
  if (spline.closed) commands.push('Z');
  return commands.join(' ');
}
