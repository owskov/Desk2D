import { samplePolyline, type Point2D } from '@geom/index';
import { sampleSplineEntity } from './entityOps';
import type { CadEntity } from './types';

/**
 * Cut size in drawing units, along and across the grain. With no fixed grain the cut list and
 * nesting both use the drawing X and Y axes. Never use a padded collision box for a finished size.
 */
export function panelSize(entity: CadEntity | undefined, ring?: readonly Point2D[], grainDeg = entity?.cutListMeta?.grainAngleDeg ?? 0) {
  const rad = grainDeg * Math.PI / 180;
  if (entity?.type === 'circle') return { width: 2 * entity.radius, height: 2 * entity.radius };
  if (entity?.type === 'ellipse' && (entity.startAngle === undefined || entity.endAngle === undefined ||
      Math.abs(entity.endAngle - entity.startAngle) < 1e-6 ||
      Math.abs(Math.abs(entity.endAngle - entity.startAngle) - 2 * Math.PI) < 1e-3)) {
    const t = rad - (entity.rotation ?? 0);
    const c = Math.cos(t), s = Math.sin(t);
    return { width: 2 * Math.hypot(entity.rx * c, entity.ry * s), height: 2 * Math.hypot(entity.rx * s, entity.ry * c) };
  }
  if (!ring && entity?.type === 'polyline' && entity.vertices.length >= 2) {
    ring = entity.vertices.some(v => v.bulge) ? samplePolyline(entity.vertices, entity.closed) : entity.vertices;
  }
  if (!ring && entity?.type === 'spline' && entity.closed && entity.points.length >= 3) ring = sampleSplineEntity(entity, 256);
  if (!ring?.length) return undefined;
  const c = Math.cos(rad), s = Math.sin(rad);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) {
    const x = p.x * c + p.y * s;
    const y = p.y * c - p.x * s;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { width: maxX - minX, height: maxY - minY };
}
