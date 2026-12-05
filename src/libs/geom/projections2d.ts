import { Point2D } from './types';
import { pt } from './vec';

/**
 * GAP-10: Pure 2D Isometric, Dimetric, Cabinet, Cavalier, and Cylinder Projections.
 * Analytically maps circles and circular arcs through any 2×2 affine projection matrix
 * into exact ellipses / elliptical arcs via symmetric eigendecomposition of M * M^T (zero polygon faceting!).
 */

export type Projection2DMode =
  | 'iso-top'
  | 'iso-left'
  | 'iso-right'
  | 'dimetric'
  | 'cabinet'
  | 'cavalier'
  | 'cylinder';

export interface Affine2x2 {
  /** Column 1 (image of unit X): (a, c) */
  a: number;
  /** Column 2 (image of unit Y): (b, d) */
  b: number;
  c: number;
  d: number;
}

export interface ProjectedEllipse {
  center: Point2D;
  rx: number;
  ry: number;
  rotation: number;
  startAngle?: number;
  endAngle?: number;
}

const DEG = Math.PI / 180;

/**
 * Return the exact 2×2 linear projection matrix mapping local 2D coordinates (u, v)
 * to projected 2D sheet coordinates (x, y).
 */
export function getProjectionMatrix2D(mode: Exclude<Projection2DMode, 'cylinder'>): Affine2x2 {
  const c30 = Math.cos(30 * DEG); // ~0.8660254
  const s30 = Math.sin(30 * DEG); // 0.5
  switch (mode) {
    case 'iso-top':
      // X goes +30°, Y goes +150°
      return { a: c30, b: -c30, c: s30, d: s30 };
    case 'iso-left':
      // Standard CAD left isoplane (det = +cos30 > 0, non-mirrored): X goes -30° (right-down), Y goes +90° (vertical)
      return { a: c30, b: 0, c: -s30, d: 1 };
    case 'iso-right':
      // X goes +30° (right-up), Y goes +90° (vertical)
      return { a: c30, b: 0, c: s30, d: 1 };
    case 'dimetric': {
      // DIN ISO 5456-3 (DIN 5) dimetric: X at +7° (scale 1.0), Y at +138° (scale 0.5) -> 131° between axes
      const c7 = Math.cos(7 * DEG);
      const s7 = Math.sin(7 * DEG);
      const c42 = Math.cos(42 * DEG);
      const s42 = Math.sin(42 * DEG);
      return { a: c7, b: -0.5 * c42, c: s7, d: 0.5 * s42 };
    }
    case 'cabinet': {
      // Front X horizontal, depth Y at 45° with 0.5 foreshortening
      const f = 0.5 * Math.SQRT1_2;
      return { a: 1, b: f, c: 0, d: f };
    }
    case 'cavalier': {
      // Front X horizontal, depth Y at 45° with 1.0 foreshortening
      const f = Math.SQRT1_2;
      return { a: 1, b: f, c: 0, d: f };
    }
  }
}

export function applyProjectionPoint2D(
  p: Point2D,
  origin: Point2D,
  mode: Projection2DMode,
  cylinderRadius = 100,
): Point2D {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  if (mode === 'cylinder') {
    const r = Math.max(1e-3, cylinderRadius);
    const theta = dx / r;
    // Orthographic wrap onto vertical cylinder of radius R (x' = R*sin(theta), subtle depth foreshortening in y')
    const tilt = 20 * DEG;
    return pt(
      origin.x + r * Math.sin(theta),
      origin.y + dy * Math.cos(tilt) - r * (1 - Math.cos(theta)) * Math.sin(tilt),
    );
  }
  const m = getProjectionMatrix2D(mode);
  return pt(origin.x + m.a * dx + m.b * dy, origin.y + m.c * dx + m.d * dy);
}

/**
 * Analytically project a circle or circular arc (center, radius, optional start/end angles)
 * through a 2×2 affine matrix `M` into an exact ellipse / elliptical arc!
 *
 * Proof: Any point on the circle is `c + r*(u*cos(t) + v*sin(t))` where `u = (a, c)` and `v = (b, d)`.
 * The ellipse semi-axes are the singular values of `r * M`, i.e. square roots of the eigenvalues of `r^2 * M * M^T`,
 * and the ellipse major-axis rotation is the principal eigenvector angle of `M * M^T`.
 */
export function projectCircleToEllipse2D(
  center: Point2D,
  radius: number,
  origin: Point2D,
  mode: Exclude<Projection2DMode, 'cylinder'>,
  arcAngles?: { startAngle: number; endAngle: number; clockwise?: boolean },
): ProjectedEllipse {
  const m = getProjectionMatrix2D(mode);
  const projCenter = applyProjectionPoint2D(center, origin, mode);

  // Symmetric 2×2 matrix S = (r*M) * (r*M)^T = [[s11, s12], [s12, s22]]
  const r2 = radius * radius;
  const s11 = r2 * (m.a * m.a + m.b * m.b);
  const s12 = r2 * (m.a * m.c + m.b * m.d);
  const s22 = r2 * (m.c * m.c + m.d * m.d);

  const trace = s11 + s22;
  const diff = s11 - s22;
  const disc = Math.sqrt(diff * diff + 4 * s12 * s12);
  const lambda1 = Math.max(1e-12, 0.5 * (trace + disc));
  const lambda2 = Math.max(1e-12, 0.5 * (trace - disc));
  const rx = Math.sqrt(lambda1);
  const ry = Math.sqrt(lambda2);
  const rotation = 0.5 * Math.atan2(2 * s12, diff);

  if (!arcAngles) {
    return { center: projCenter, rx, ry, rotation };
  }

  // Map start/end/mid arc points into the projected ellipse's parametric angle space
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const toEllipseParam = (theta: number): number => {
    const ux = radius * Math.cos(theta);
    const uy = radius * Math.sin(theta);
    const px = m.a * ux + m.b * uy;
    const py = m.c * ux + m.d * uy;
    // Unrotate into ellipse-local coordinates
    const lx = px * cosR + py * sinR;
    const ly = -px * sinR + py * cosR;
    return Math.atan2(ly / ry, lx / rx);
  };

  const det = m.a * m.d - m.b * m.c;
  const sA = toEllipseParam(arcAngles.startAngle);
  const eA = toEllipseParam(arcAngles.endAngle);
  const flipOrientation = (det < 0) !== Boolean(arcAngles.clockwise);

  return {
    center: projCenter,
    rx,
    ry,
    rotation,
    startAngle: flipOrientation ? eA : sA,
    endAngle: flipOrientation ? sA : eA,
  };
}

/**
 * Analytically project a general 2D ellipse or elliptical arc through any 2×2 affine
 * projection matrix `M` into an exact ellipse / elliptical arc via SVD of `M * R(rot) * diag(rx, ry)`.
 */
export function projectEllipseToEllipse2D(
  center: Point2D,
  inRx: number,
  inRy: number,
  inRotation: number,
  origin: Point2D,
  mode: Exclude<Projection2DMode, 'cylinder'>,
  arcAngles?: { startAngle: number; endAngle: number },
): ProjectedEllipse {
  const m = getProjectionMatrix2D(mode);
  const projCenter = applyProjectionPoint2D(center, origin, mode);

  const cosI = Math.cos(inRotation);
  const sinI = Math.sin(inRotation);
  // Columns of A = M * R(inRotation) * diag(inRx, inRy)
  const ux = inRx * (m.a * cosI + m.b * sinI);
  const uy = inRx * (m.c * cosI + m.d * sinI);
  const vx = inRy * (-m.a * sinI + m.b * cosI);
  const vy = inRy * (-m.c * sinI + m.d * cosI);

  // Symmetric 2×2 S = A * A^T
  const s11 = ux * ux + vx * vx;
  const s12 = ux * uy + vx * vy;
  const s22 = uy * uy + vy * vy;

  const trace = s11 + s22;
  const diff = s11 - s22;
  const disc = Math.sqrt(diff * diff + 4 * s12 * s12);
  const rx = Math.sqrt(Math.max(1e-12, 0.5 * (trace + disc)));
  const ry = Math.sqrt(Math.max(1e-12, 0.5 * (trace - disc)));
  const rotation = 0.5 * Math.atan2(2 * s12, diff);

  if (!arcAngles) {
    return { center: projCenter, rx, ry, rotation };
  }

  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const toEllipseParam = (theta: number): number => {
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const px = ux * ct + vx * st;
    const py = uy * ct + vy * st;
    const lx = px * cosR + py * sinR;
    const ly = -px * sinR + py * cosR;
    return Math.atan2(ly / ry, lx / rx);
  };

  const detA = ux * vy - uy * vx;
  const sA = toEllipseParam(arcAngles.startAngle);
  const eA = toEllipseParam(arcAngles.endAngle);
  const flipOrientation = detA < 0;

  return {
    center: projCenter,
    rx,
    ry,
    rotation,
    startAngle: flipOrientation ? eA : sA,
    endAngle: flipOrientation ? sA : eA,
  };
}
