import { dist, type Point2D } from '@geom/index';
import { lengthReadingLine, parseAngleExpr, parseCadInput, withInputUnits, type CadUnit } from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { ENGRAVE_PLACE_COMMAND } from './engraveCommands';

/**
 * vinkel-broek-og-valg-01: the command steps where a bare number typed on the command line, at the cursor, in a
 * script or from LISP is an angle in degrees. There it is read the same way in every unit, as in beta.38:
 * 45-1/2 is 45 minus 1/2 = 44.5 (45+1/2 is 45.5), never the inch length 45 and 1/2. Lengths inside a typed point
 * (@6-3/4,0) still follow the drawing's units.
 */
export function isAngleInputStep(state: ActiveCommandState | null | undefined): boolean {
  if (!state || state.pointModifier) return false;
  switch (state.name) {
    case 'DIMEDIT': return state.step > 0;
    case 'ROTATE':
      // The angle (also Copy), the new absolute angle after Reference, and a reference angle typed instead of two points.
      return (state.step === 1 && (!state.mode || state.mode === 'REF_NEW')) || state.mode === 'REF_BASE' || state.mode === 'REF_SECOND';
    case 'ARC':
      // Included angle. SER is a radius and SCL/CSL a chord length in the same step.
      return state.step === 2 && (state.mode === 'SEA' || state.mode === 'SCA' || state.mode === 'CSA');
    case 'RECTANG':
      return state.mode === 'WAIT_R';
    case 'UCS':
      return state.mode === 'ANG' || state.mode === 'ZROT';
    case 'TEXT':
      // The rotation question after the height (tekst-i-drejet-ucs-01); TEXT_ROTATION_STEP in commandRunner.ts.
      return state.step === 3;
    case 'XLINE':
      return state.mode === 'A_WAIT';
    case 'PLACEBLOCK':
    case 'IMAGEATTACH':
    case 'PDFATTACH':
      return state.mode === 'ROTATE_INPUT';
    case 'LENGTHEN':
      // Percentage is a plain number (not an imperial length): 100-1/2 is 99.5 in inches/feet too.
      // Delta and Total remain length steps.
      return state.mode === 'WAIT_PERCENT' || state.mode === 'percent';
    case ENGRAVE_PLACE_COMMAND:
      return true;
    default:
      return state.blockXref?.kind === 'xattach' && state.mode === 'ROT_INPUT';
  }
}

/**
 * An angle typed as text outside a command step (the rotation in a script's or LISP's TEXT pt height rotation text):
 * degrees as on the command line, with the same history line when 45-1/2 could also mean 45 and 1/2.
 */
export function readTypedAngle(text: string, units: CadUnit | null): { value: number | null; logs: string[] } {
  const { result, readings } = withInputUnits(units, () => parseAngleExpr(text), true);
  return { value: result, logs: readings.map(lengthReadingLine) };
}

/** `<45`: what is left after `<`, when it is an angle. */
function angleLockText(typed: string): string | null {
  const m = /^<\s*(\S.*)$/.exec(typed);
  return m && parseAngleExpr(m[1]) !== null ? m[1].trim() : null;
}

const samePlace = (a: Point2D | null | undefined, b: Point2D | null | undefined) => !!a && !!b && dist(a, b) < 1e-9;

/**
 * `<45` typed where a point is asked for from a base point (LINE, PLINE, MOVE …). Desk2D has no angle lock, so the
 * input is refused with the form that works (@10<45), and the bare number typed next is not drawn as a length toward
 * the cursor (which is not at 45°): it is refused with @10<45 as well. A click, any other input or the next point
 * ends that. Returns null for every other input, which the command reads as before.
 */
export function tryHandleAngleLockInput(state: ActiveCommandState, rawInput: string, textStep: boolean): CommandActionResult | null {
  if (textStep || !state.basePoint) return null;
  const typed = rawInput.trim();
  const angle = angleLockText(typed);
  if (angle !== null) {
    return {
      nextState: { ...state, refusedAngleLock: { angle, at: state.basePoint } },
      logs: [`Invalid input "${typed}": there is no angle lock with <. Type the length and the angle together, for example @10<${angle}.`],
    };
  }
  const refused = state.refusedAngleLock;
  if (!refused || !samePlace(refused.at, state.basePoint)) return null;
  // Only a bare number (a length toward the cursor); 10,5 is a point unless commas are decimal marks.
  if (parseCadInput(typed).kind !== 'number') return null;
  return {
    nextState: { ...state, refusedAngleLock: undefined },
    logs: [`${typed} was not used as a length toward the cursor, because there is no angle lock with <${refused.angle}. Type @${typed}<${refused.angle}.`],
  };
}
