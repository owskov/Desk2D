import { Arc2D, BBox, Circle2D, Ellipse2D, Point2D } from './types';
import { isAngleOnArc } from './vec';

export function emptyBBox(): BBox {
  return {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
}

export function isBBoxValid(b: BBox): boolean {
  return (
    Number.isFinite(b.minX) &&
    Number.isFinite(b.minY) &&
    Number.isFinite(b.maxX) &&
    Number.isFinite(b.maxY) &&
    b.minX <= b.maxX &&
    b.minY <= b.maxY
  );
}

export function bboxFromPoints(points: readonly Point2D[]): BBox {
  const b = emptyBBox();
  for (const p of points) {
    if (p.x < b.minX) b.minX = p.x;
    if (p.y < b.minY) b.minY = p.y;
    if (p.x > b.maxX) b.maxX = p.x;
    if (p.y > b.maxY) b.maxY = p.y;
  }
  return b;
}

export function bboxFromRect(p1: Point2D, p2: Point2D): BBox {
  return {
    minX: Math.min(p1.x, p2.x),
    minY: Math.min(p1.y, p2.y),
    maxX: Math.max(p1.x, p2.x),
    maxY: Math.max(p1.y, p2.y),
  };
}

export function bboxUnion(a: BBox, b: BBox): BBox {
  if (!isBBoxValid(a)) return { ...b };
  if (!isBBoxValid(b)) return { ...a };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function bboxExpand(b: BBox, pad: number): BBox {
  return {
    minX: b.minX - pad,
    minY: b.minY - pad,
    maxX: b.maxX + pad,
    maxY: b.maxY + pad,
  };
}

export function bboxIntersects(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** True if `outer` completely contains `inner` */
export function bboxContainsBBox(outer: BBox, inner: BBox): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

export function bboxContainsPoint(b: BBox, p: Point2D): boolean {
  return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
}

export function bboxCenter(b: BBox): Point2D {
  return { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5 };
}

export function bboxSize(b: BBox): { width: number; height: number } {
  return { width: Math.max(0, b.maxX - b.minX), height: Math.max(0, b.maxY - b.minY) };
}

export function bboxFromCircle(c: Circle2D): BBox {
  return {
    minX: c.center.x - c.radius,
    minY: c.center.y - c.radius,
    maxX: c.center.x + c.radius,
    maxY: c.center.y + c.radius,
  };
}

export function bboxFromArc(arc: Arc2D): BBox {
  const pts: Point2D[] = [
    {
      x: arc.center.x + arc.radius * Math.cos(arc.startAngle),
      y: arc.center.y + arc.radius * Math.sin(arc.startAngle),
    },
    {
      x: arc.center.x + arc.radius * Math.cos(arc.endAngle),
      y: arc.center.y + arc.radius * Math.sin(arc.endAngle),
    },
  ];
  const cardinals = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
  for (const ang of cardinals) {
    if (isAngleOnArc(ang, arc.startAngle, arc.endAngle, !!arc.clockwise)) {
      pts.push({
        x: arc.center.x + arc.radius * Math.cos(ang),
        y: arc.center.y + arc.radius * Math.sin(ang),
      });
    }
  }
  return bboxFromPoints(pts);
}

export function bboxFromEllipse(el: Ellipse2D): BBox {
  const c = Math.cos(el.rotation);
  const s = Math.sin(el.rotation);
  const halfW = Math.hypot(el.rx * c, el.ry * s);
  const halfH = Math.hypot(el.rx * s, el.ry * c);
  return {
    minX: el.center.x - halfW,
    minY: el.center.y - halfH,
    maxX: el.center.x + halfW,
    maxY: el.center.y + halfH,
  };
}
