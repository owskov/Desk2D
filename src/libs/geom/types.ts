export const EPS = 1e-9;
export const TWO_PI = Math.PI * 2;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export interface Point2D {
  x: number;
  y: number;
}

export type Vec2 = Point2D;

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * 2D Affine transformation matrix:
 * | a  c  e |   | x |   | a*x + c*y + e |
 * | b  d  f | * | y | = | b*x + d*y + f |
 * | 0  0  1 |   | 1 |   |       1       |
 */
export interface Matrix2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface Segment2D {
  p1: Point2D;
  p2: Point2D;
}

export interface Circle2D {
  center: Point2D;
  radius: number;
}

export interface Arc2D {
  center: Point2D;
  radius: number;
  /** Start angle in radians (CCW from +X axis) */
  startAngle: number;
  /** End angle in radians (CCW from +X axis) */
  endAngle: number;
  /** If true, sweeps clockwise from startAngle to endAngle; default false (CCW, matching DXF/AutoCAD) */
  clockwise?: boolean;
}

export interface Ellipse2D {
  center: Point2D;
  rx: number;
  ry: number;
  /** Rotation in radians CCW */
  rotation: number;
  startAngle?: number;
  endAngle?: number;
}

export interface PolylineVertex {
  x: number;
  y: number;
  /** DXF bulge: tan(includedAngle / 4). 0 = straight line, >0 = CCW arc, <0 = CW arc */
  bulge?: number;
  /**
   * Width at the start and end of the segment that starts here (DXF 40/41). Only set when the widths differ
   * between segments; a polyline with one width everywhere keeps it in the entity's `width` (DXF 43).
   */
  startWidth?: number;
  endWidth?: number;
}

export type CurvePrimitive =
  | { kind: 'segment'; p1: Point2D; p2: Point2D }
  | { kind: 'ray'; origin: Point2D; dir: Vec2 }
  | { kind: 'xline'; origin: Point2D; dir: Vec2 }
  | { kind: 'circle'; center: Point2D; radius: number }
  | { kind: 'arc'; center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise?: boolean };
