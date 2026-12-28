import type { CadEntity } from '@core/index';
import type { Point2D } from '@geom/index';
import { angleBetweenPoints, dist } from '@geom/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

// ELLIPSE steps (tegn-pline-ellipse-01). A point first is still the center, so scripts and typed patterns such as
// `ELLIPSE 50,-10 55,-10 50,0` give the same ellipse as before. Axis end (E) starts from one end of an axis instead,
// and Arc (A) asks for a start and an end angle after the axes and makes an elliptical arc.
//
// Steps: 0 = center or first axis end, 1 = major axis end or other axis end, 2 = distance to the other axis,
// 3 = start angle, 4 = end angle (Arc only). From step 2 on, points are always [center, major axis end].

type EllipseEntity = Extract<CadEntity, { type: 'ellipse' }>;
type BaseProps = Omit<CadEntity, 'type'>;

type Choice = { label: string; keyword: string };
const AXIS_END: Choice = { label: 'Axis end', keyword: 'E' };
const CENTER: Choice = { label: 'Center', keyword: 'C' };
const ARC: Choice = { label: 'Arc', keyword: 'A' };

/** The first ELLIPSE step: center first (as before) or axis end first, for an ellipse or an elliptical arc. */
export function ellipseFirstStep(state: ActiveCommandState, axis: boolean, arc: boolean, isometric = false): ActiveCommandState {
  const options = axis ? [CENTER] : [AXIS_END];
  if (!arc) options.push(ARC);
  if (isometric) options.push({ label: 'Isocircle', keyword: 'I' });
  const list = `[${options.map((o) => o.label).join('/')}]`;
  const what = axis
    ? (arc ? 'Specify axis endpoint of elliptical arc' : 'Specify axis endpoint of ellipse')
    : (arc ? 'Specify center of elliptical arc' : 'Specify center point');
  return {
    ...state,
    step: 0,
    mode: axis ? 'AXIS' : undefined,
    ellipseArc: arc || undefined,
    points: [],
    basePoint: null,
    numbers: undefined,
    prompt: `ELLIPSE ${what} or ${list}:`,
    options: options.map((o) => ({ ...o })),
  };
}

/** E, C and A typed at the first step. Null for any other input. */
export function ellipseChoiceInput(state: ActiveCommandState, raw: string): CommandActionResult | null {
  if (state.name !== 'ELLIPSE' || state.step !== 0 || state.points.length > 0) return null;
  const word = raw.trim().toUpperCase();
  const arc = !!state.ellipseArc;
  if (word === 'E' || word === 'AXIS' || word === 'AXIS END') return { nextState: ellipseFirstStep(state, true, arc) };
  if (word === 'C' || word === 'CENTER' || word === 'CENTRE') return { nextState: ellipseFirstStep(state, false, arc) };
  if (word === 'A' || word === 'ARC') {
    if (arc) return { nextState: state, logs: ['ELLIPSE: Arc is already on. Click the center, or type E to start from an axis end.'] };
    return { nextState: ellipseFirstStep(state, state.mode === 'AXIS', true) };
  }
  return null;
}

const AXIS_ZERO = 'ELLIPSE: Major and minor axis radii must be greater than 0.';

/** The second point of Axis end mode: the center is the middle of the axis. */
export function ellipseAxisPoint(state: ActiveCommandState, pt: Point2D): CommandActionResult {
  if (state.points.length === 0) {
    return { nextState: { ...state, step: 1, points: [pt], basePoint: pt, prompt: 'ELLIPSE Specify other endpoint of axis:', options: [] } };
  }
  const first = state.points[0];
  if (dist(first, pt) < 2e-4) return { nextState: state, logs: [AXIS_ZERO] };
  const center = { x: (first.x + pt.x) / 2, y: (first.y + pt.y) / 2 };
  return {
    nextState: { ...state, step: 2, points: [center, pt], basePoint: center, prompt: 'ELLIPSE Specify distance to other axis:', options: [] },
  };
}

/** The ellipse the axes give so far. */
export function ellipseOf(state: ActiveCommandState, ry: number, base: BaseProps): EllipseEntity {
  const center = state.points[0];
  return { ...(base as Omit<EllipseEntity, 'type'>), type: 'ellipse', center, rx: dist(center, state.points[1]), ry, rotation: angleBetweenPoints(center, state.points[1]) };
}

/** Ellipse parameter for the ray from the centre at polar angle `phi` (relative to the major axis). */
function paramForPolar(rx: number, ry: number, phi: number): number {
  return Math.atan2(rx * Math.sin(phi), ry * Math.cos(phi));
}

const deg = (rad: number) => {
  const d = ((rad * 180) / Math.PI) % 360;
  return d < 0 ? d + 360 : d;
};

/**
 * After the distance to the other axis: a whole ellipse, or for Arc the start angle step. `log` is the line the
 * whole ellipse writes; the click and the typed distance keep their own wording, as before.
 */
export function ellipseAfterAxes(state: ActiveCommandState, ry: number, base: BaseProps, log: string): CommandActionResult {
  const ent = ellipseOf(state, ry, base);
  if (ent.rx < 1e-4 || ry < 1e-4) return { nextState: state, logs: [AXIS_ZERO] };
  if (state.ellipseArc) {
    return {
      nextState: { ...state, step: 3, numbers: [ry], basePoint: ent.center, prompt: 'ELLIPSE Specify start angle:', options: [] },
    };
  }
  return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true, logs: [log] };
}

/** Polar angle (radians, from the major axis) of a clicked point at the angle steps. */
export function ellipsePolarOfPoint(state: ActiveCommandState, pt: Point2D): number {
  const center = state.points[0];
  return angleBetweenPoints(center, pt) - angleBetweenPoints(center, state.points[1]);
}

/** Start angle (step 3) or end angle (step 4) given as a polar angle in radians from the major axis. */
export function ellipseArcAngle(state: ActiveCommandState, phi: number, base: BaseProps, prec: number): CommandActionResult {
  const ry = state.numbers?.[0] ?? 0;
  if (state.step === 3) {
    return { nextState: { ...state, step: 4, numbers: [ry, phi], prompt: 'ELLIPSE Specify end angle:' } };
  }
  const start = state.numbers?.[1] ?? 0;
  const sweep = deg(phi - start);
  if (sweep < 1e-6 || sweep > 360 - 1e-6) {
    return { nextState: state, logs: ['ELLIPSE: The end angle must differ from the start angle.'] };
  }
  const ent = ellipseArcEntity(state, ry, start, phi, base);
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
    pushUndo: true,
    logs: [`ELLIPSE created (rx=${ent.rx.toFixed(prec)}, ry=${ry.toFixed(prec)}, ${deg(start).toFixed(1)}°–${deg(phi).toFixed(1)}°).`],
  };
}

/** The elliptical arc counter-clockwise from polar angle `start` to `end` (radians from the major axis). */
export function ellipseArcEntity(state: ActiveCommandState, ry: number, start: number, end: number, base: BaseProps): EllipseEntity {
  const ent = ellipseOf(state, ry, base);
  return { ...ent, startAngle: paramForPolar(ent.rx, ry, start), endAngle: paramForPolar(ent.rx, ry, end) };
}
