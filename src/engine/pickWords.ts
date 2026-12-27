/**
 * L (last object), P (previous selection) and ALL typed at a step that picks ONE object (tastatur-valg-01).
 *
 * Multi-object steps (mode SELECT, as in MOVE or ERASE) already take these words in the shared selection handler.
 * Steps that pick one object by a click (FILLET, CHAMFER, OFFSET, TRIM, EXTEND …) handle them here, in one place:
 * the word chooses the object, and a point on it stands in for the click, so the step does exactly what a click
 * there would do. ALL, and a previous selection of several objects, are refused with a reason, because the step
 * takes one object. A word the command already has as its own option keeps that meaning (see `ownWord`).
 */
import { arcMidpoint, bulgeToArc, type Point2D } from '@geom/index';
import type { CadEntity } from '@core/types';

export type PickWord = 'LAST' | 'PREVIOUS' | 'ALL';

export function readPickWord(raw: string): PickWord | null {
  const up = raw.trim().toUpperCase();
  if (up === 'L' || up === 'LAST') return 'LAST';
  if (up === 'P' || up === 'PREVIOUS') return 'PREVIOUS';
  if (up === 'ALL') return 'ALL';
  return null;
}

/**
 * The one-object pick steps that take L, P and ALL (state.name; the step itself is checked by `isObjectPickStep`).
 * Left out, with the reason:
 * - mode SELECT / Power Edit picks: the shared selection handler already takes ALL, L and P.
 * - EXPLODE, -ARRAY path: their own L / P / ALL with the same meaning.
 * - ROOMTAG, LAYMRG and the layer picks: a typed word is a room or layer name.
 * - WALLOPENING, WIRECONNECT: they ask for a place, and a typed command name (L = LINE) ends the tool and starts it.
 * - DELCONSTRAINT, CONSTRAIN_PICK, the GC and DC rule picks, SKETCHDIM: they pick edges of rules, and have their own words (ALL, C, L).
 * - STRETCH, MSTRETCH: they take window corners, not objects.
 */
export const PICK_WORD_COMMANDS: ReadonlySet<string> = new Set([
  'TRIM', 'EXTEND', 'CENTERMARK', 'CENTERLINE', 'MATCHPROP', 'BLEND', 'SUBTRACT', 'BREAKATPOINT', 'DIMBREAK',
  'RESTORECORNER', 'FILLETRAD', 'ARRAYEDIT', 'OFFSET', 'FILLET', 'CHAMFER', 'BREAK', 'DIVIDE', 'MEASURE',
  'LENGTHEN', 'DIMRADIUS', 'DIMDIAMETER', 'DIMARC', 'DIMJOGGED', 'CIRCLE', 'AREA', 'SYMOFFSET',
]);

/**
 * Points on the object, in the order they are tried, that stand in for a click on it: the middle first.
 * The caller keeps the first point that picks exactly this object.
 */
export function pickPointsOn(e: CadEntity): Point2D[] {
  const along = (a: Point2D, b: Point2D, t: number): Point2D => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  switch (e.type) {
    case 'line':
      return [0.5, 0.25, 0.75].map((t) => along(e.p1, e.p2, t));
    case 'polyline': {
      const v = e.vertices;
      const pts: Point2D[] = [];
      const count = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < count; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        const arc = a.bulge ? bulgeToArc(a, b, a.bulge) : null;
        pts.push(arc ? arcMidpoint(arc) : along(a, b, 0.5));
      }
      return pts;
    }
    case 'circle':
      return [0, Math.PI / 2, Math.PI, Math.PI * 1.5].map((t) => ({ x: e.center.x + e.radius * Math.cos(t), y: e.center.y + e.radius * Math.sin(t) }));
    case 'arc':
      return [arcMidpoint(e)];
    case 'ellipse': {
      const c = Math.cos(e.rotation);
      const s = Math.sin(e.rotation);
      const at = (t: number) => {
        const x = e.rx * Math.cos(t);
        const y = e.ry * Math.sin(t);
        return { x: e.center.x + x * c - y * s, y: e.center.y + x * s + y * c };
      };
      const t0 = e.startAngle ?? 0;
      const t1 = e.endAngle ?? Math.PI * 2;
      const span = ((t1 - t0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
      return [at(t0 + span / 2), at(t0 + span / 4)];
    }
    default: {
      const pts: Point2D[] = [];
      const anyE = e as unknown as Record<string, unknown>;
      for (const key of ['position', 'center', 'p1', 'insertPoint', 'origin']) {
        const p = anyE[key] as Point2D | undefined;
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pts.push(p);
      }
      const verts = anyE.vertices as Point2D[] | undefined;
      if (Array.isArray(verts) && verts.length >= 2) pts.push(along(verts[0], verts[1], 0.5));
      const ctrl = anyE.controlPoints as Point2D[] | undefined;
      if (Array.isArray(ctrl) && ctrl.length) pts.push(ctrl[0]);
      return pts;
    }
  }
}
