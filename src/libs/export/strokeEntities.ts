import { createId, type CadEntity, type ImageEntity } from '@core/index';
import { clipSegmentToPolygons, dist, pointInPolygon, rotatePoint, simplifyPolylineDP, type Point2D } from '@geom/index';
import { fitCircle } from '@geom/fitCircle';
import { traceStrokes } from '@geom/strokeTrace';

function roundStroke(points: Point2D[], closed: boolean, tolerance: number) {
  if (points.length < 10) return null;
  const fit = fitCircle(points);
  if (!fit || fit.radius < 2 * tolerance) return null;
  const { center, radius } = fit;
  const angle = (p: Point2D) => Math.atan2(p.y - center.y, p.x - center.x);
  const startAngle = angle(points[0]);
  let prev = startAngle, sweep = 0, travel = 0;
  for (const p of points) {
    if (Math.abs(dist(p, center) - radius) > tolerance) return null;
    const a = angle(p), d = Math.atan2(Math.sin(a - prev), Math.cos(a - prev));
    if (Math.abs(d) > 0.65) return null;
    sweep += d; travel += Math.abs(d); prev = a;
  }
  if (travel > Math.abs(sweep) + 0.2) return null;
  if (closed) return Math.abs(Math.abs(sweep) - Math.PI * 2) < 0.65 ? { type: 'circle' as const, ...fit } : null;
  if (Math.abs(sweep) < Math.PI / 3 || Math.abs(sweep) >= Math.PI * 2) return null;
  return { type: 'arc' as const, ...fit, startAngle, endAngle: prev, clockwise: sweep < 0 };
}

// Test the full chain against the four sides, not just its extremal points.
// This also reconstructs the corners rounded off by thinning a thick stroke.
function rectangle(points: Point2D[], tolerance: number) {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x); right = Math.max(right, p.x);
    bottom = Math.min(bottom, p.y); top = Math.max(top, p.y);
  }
  const shortSide = Math.min(right - left, top - bottom);
  if (shortSide < 6) return null;
  tolerance = Math.min(tolerance, shortSide * 0.075);
  if (points.some(p => Math.min(p.x - left, right - p.x, p.y - bottom, top - p.y) > tolerance)) return null;
  return [{ x: left, y: bottom }, { x: right, y: bottom }, { x: right, y: top }, { x: left, y: top }];
}

export function strokeEntities(image: ImageEntity, width: number, height: number, mask: Uint8Array,
  filter: boolean, epsilon: number, base: Omit<CadEntity, 'type'>) {
  const { paths, removed } = traceStrokes(width, height, mask, filter);
  const entities: CadEntity[] = [];
  const sx = image.width / width, sy = image.height / height;
  const world = (p: Point2D) => rotatePoint({
    x: image.position.x + p.x * sx, y: image.position.y + p.y * sy,
  }, image.position, image.rotation || 0);
  const clip = image.clipPolygon && image.clipPolygon.length >= 3 ? image.clipPolygon : null;
  const line = (p1: Point2D, p2: Point2D) => {
    if (dist(p1, p2) > 1e-9) entities.push({ ...base, id: createId(), type: 'line', p1, p2 });
  };
  for (const { points, closed } of paths) {
    const rect = closed && rectangle(points, 1.5);
    const raw = points.map(world);
    const vertices = rect ? rect.map(world) : simplifyPolylineDP(closed ? [...points, points[0]] : points, epsilon).map(world);
    if (closed && !rect) vertices.pop();
    if (clip && (raw.some(p => !pointInPolygon(p, clip)) || vertices.some(p => !pointInPolygon(p, clip)))) {
      for (let i = 0; i < vertices.length - (closed ? 0 : 1); i++) {
        const a = vertices[i], b = vertices[(i + 1) % vertices.length];
        for (const { p1, p2 } of clipSegmentToPolygons(a, b, [clip])) line(p1, p2);
      }
      continue;
    }
    const round = !rect && roundStroke(raw, closed, Math.min(sx, sy) * 1.05);
    if (round) entities.push({ ...base, id: createId(), ...round });
    else if (!closed && vertices.length === 2) line(vertices[0], vertices[1]);
    else if (vertices.length >= 3) entities.push({ ...base, id: createId(), type: 'polyline', vertices, closed });
  }
  return { entities, skipped: removed };
}
