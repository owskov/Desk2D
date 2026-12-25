import { DEG2RAD, type Point2D } from '@geom/index';
import { ucsRotation } from './coords';
import { rotateEntity, ucsToWorld, worldToUcs } from './entityOps';
import type { CadEntity, UcsState } from './types';

/**
 * tekst-i-drejet-ucs-01: what the user places from a dialog follows the current UCS, as when it is typed on the
 * command line. The MTEXT, INSERT and BLOCK dialogs show and take positions in UCS coordinates and rotations from
 * the UCS X axis; the drawing keeps world coordinates. Without a UCS every function returns its input unchanged.
 */

/** A world point as the dialog shows it (UCS coordinates). */
export function dialogPointFromWorld(p: Point2D, ucs?: UcsState | null): Point2D {
  return worldToUcs(p, ucs ?? undefined);
}

/** A point typed in a dialog (UCS coordinates) as a world point. */
export function dialogPointToWorld(p: Point2D, ucs?: UcsState | null): Point2D {
  return ucsToWorld(p, ucs ?? undefined);
}

/** A rotation typed in a dialog (degrees from the UCS X axis) as the world rotation in radians. */
export function dialogRotationToWorld(rotDeg: number, ucs?: UcsState | null): number {
  const deg = Number.isFinite(rotDeg) ? rotDeg : 0;
  return deg * DEG2RAD + ucsRotation(ucs);
}

/**
 * BLOCK in a rotated UCS: the definition holds the objects in the UCS axes (a line along the UCS X axis is along the
 * block's X axis, as AutoCAD LT stores it), so a copy with the UCS rotation looks exactly like the picked objects.
 */
export function blockEntitiesInUcs<T extends CadEntity>(entities: readonly T[], basePoint: Point2D, ucs?: UcsState | null): T[] {
  const rot = ucsRotation(ucs);
  return rot === 0 ? [...entities] : entities.map((e) => rotateEntity(e, basePoint, -rot));
}

/** The current UCS as a DWG/DXF file stores it: origin and the X and Y axis directions (world units). */
export interface UcsFileAxes {
  origin: Point2D;
  xDir: Point2D;
  yDir: Point2D;
}

/**
 * The UCS to write to a file, or null for the world UCS, so a drawing without a UCS is written exactly as before.
 * Axis directions are rounded to 1e-12, so 90° gives (0, 1) and not (6e-17, 1).
 */
export function ucsFileAxes(ucs?: UcsState | null): UcsFileAxes | null {
  if (!ucs) return null;
  const rot = ucsRotation(ucs);
  const ox = Number.isFinite(ucs.origin?.x) ? ucs.origin.x : 0;
  const oy = Number.isFinite(ucs.origin?.y) ? ucs.origin.y : 0;
  if (rot === 0 && ox === 0 && oy === 0) return null;
  const r = (v: number) => (Math.abs(v) < 1e-12 ? 0 : Math.round(v * 1e12) / 1e12);
  const c = r(Math.cos(rot));
  const s = r(Math.sin(rot));
  return { origin: { x: ox, y: oy }, xDir: { x: c, y: s }, yDir: { x: -s, y: c } };
}

/**
 * The UCS read from a file (origin and X axis direction), or null when the file has the world UCS or no usable
 * axis. The rotation is in (-π, π]; a 3D axis that leaves the XY plane is read by its XY part.
 */
export function ucsFromFileAxes(origin: Partial<Point2D> | null | undefined, xDir: Partial<Point2D> | null | undefined): UcsState | null {
  const ox = Number.isFinite(origin?.x) ? (origin!.x as number) : 0;
  const oy = Number.isFinite(origin?.y) ? (origin!.y as number) : 0;
  const dx = Number.isFinite(xDir?.x) ? (xDir!.x as number) : 1;
  const dy = Number.isFinite(xDir?.y) ? (xDir!.y as number) : 0;
  const len = Math.hypot(dx, dy);
  let rotation = len > 1e-9 ? Math.atan2(dy, dx) : 0;
  if (Math.abs(rotation) < 1e-12) rotation = 0;
  if (rotation === 0 && ox === 0 && oy === 0) return null;
  return { origin: { x: ox, y: oy }, rotation };
}
