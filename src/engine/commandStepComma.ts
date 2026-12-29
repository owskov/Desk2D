/**
 * Explicit classification of every interactive command step for "Comma on the command line" (#252 / komma-forvalg-tal-01).
 *
 * - `number-only`: ONLY one number (or keyword/formula) is valid on the command line. A comma-pair in `separator` mode
 *   must NEVER become a size, distance, angle or click — it is refused with a short hint and the text is kept.
 * - `number-or-point`: Primarily waits for one number (so the one-time dialog opens when unset, with Decimal mark
 *   pre-selected), AND a real point (x,y) is also a legal CAD answer (distance, radius or direction from base point).
 * - `point`: Expects a point, pick, keyword or comma-separated list (e.g. TCOUNT, WORKSHEET EDIT, VPLAYER, ARRAYEDIT).
 *
 * Safe fallback: any unlisted future command whose prompt matches `promptExpectsNumber` defaults to `number-only`,
 * so a new single-number step can never silently misread a comma-pair as coordinates.
 */
import { decideTypedComma, type CommaReading, type TypedCommaMode, promptExpectsNumber, type CommaStepRole } from '@core/index';
import { isAngleInputStep } from './angleInput';
import type { ActiveCommandState } from './commandRunner';

const DIM_CONSTRAINT_CMDS = new Set([
  'DCHORIZ',
  'DCVERT',
  'DCALIGNED',
  'DCDISTANCE',
  'DCRADIUS',
  'DCDIAMETER',
  'DCANGLE',
]);

const ARC_NUM_OR_POINT_MODES = new Set(['SER', 'SEA', 'SCA', 'SCL', 'CSA', 'CSL']);

const ARRAY_NUMBER_MODES = new Set(['R_ROWS', 'R_COLS', 'R_ROWSP', 'R_COLSP', 'PO_COUNT', 'PO_FILL', 'PA_VALUE']);

const COMMA_LIST_CMDS = new Set(['TCOUNT', 'ARRAYEDIT']);

/** Space may begin the fractional part of a distance or coordinate. Counts,
 * format codes and dimensionless settings still use Space to submit. */
export function isLengthSpaceStep(state: ActiveCommandState): boolean {
  if (!state || isAngleInputStep(state)) return false;
  if (state.pointModifier) return true;
  const { name, mode, step } = state;
  switch (name) {
    case 'POLYGON': return step !== 0 || mode === 'EDGE' || mode === 'CENTER';
    case '-ARRAY': return mode === 'R_ROWSP' || mode === 'R_COLSP' || (mode === 'PA_VALUE' && state.numbers?.[0] === 1);
    case 'SCALE': return step !== 1 || mode === 'REF_BASE' || mode === 'REF_NEW';
    case 'HATCH': return mode !== 'WAIT_PAT_SCALE' && mode !== 'WAIT_PAT_ANGLE';
    case 'SPIRAL': return mode !== 'TURNS';
    case 'PLACEBLOCK':
    case 'XATTACH': return mode !== 'SCALE_INPUT' && mode !== 'ROT_INPUT';
    case 'DIVIDE':
    case 'DIMLUNIT':
    case 'DIMSCALE':
    case 'CANNOSCALE':
    case 'CETRANSPARENCY':
    case 'TCOUNT':
    case 'ARRAYEDIT':
    case 'DCANGLE':
    case 'WORKSHEET': return false;
  }
  if (commandStepCommaRole(state) !== 'number-only') return true;
  return lengthCommands.has(name);
}

const lengthCommands = new Set([
  'OFFSET', 'RECTANG', 'CIRCLE', 'FILLET', 'FILLETRAD', 'CHAMFER', 'LENGTHEN', 'TEXT', 'ARCTEXT',
  'SKETCHDIM', 'DONUT', 'MLINE', 'MEASURE', 'PEDIT', 'SKETCH', 'SYMOFFSET', 'SLOT', 'SLOTEQUAL',
  'HPGAPTOL', 'CALIBRATE', 'ISOPROJECT', 'DOGBONE', 'KERFCOMP', 'FINDBLOCKS', ...DIM_CONSTRAINT_CMDS,
]);

/** Before the first pick FILLET accepts a radius without the R option. */
export function acceptsDirectFilletRadius(state: ActiveCommandState): boolean {
  return state.name === 'FILLET' && state.mode === undefined && state.step === 0 && !state.entityIds?.length;
}

/**
 * Determine whether `state` expects only one number (`number-only`), a number or a real point (`number-or-point`),
 * or a point/pick/list (`point`).
 */
export function commandStepCommaRole(state: ActiveCommandState | null | undefined): CommaStepRole {
  if (!state) return 'point';
  const { name, step, mode } = state;

  // Generic verb-first object selection never expects a single number.
  if (mode === 'SELECT' || mode === 'SELECT_W' || mode === 'SELECT_C') return 'point';

  // Commands whose typed syntax intentionally uses commas as list separators.
  if (COMMA_LIST_CMDS.has(name)) return 'point';
  if (name === 'WORKSHEET' && mode === 'EDIT_CELL') return 'point';
  if (name === 'WORKSHEET' && step === 1) return 'number-only';
  if (name === 'VPLAYER' && step >= 1) return 'point';
  if (name === 'MLEADERALIGN') return 'point';

  switch (name) {
    case 'RECTANG':
      if (mode === 'DIM_W' || mode === 'DIM_H' || mode === 'WAIT_C' || mode === 'WAIT_F' || mode === 'WAIT_R') {
        return 'number-only';
      }
      return 'point';

    case 'OFFSET':
      // Step 0 (initial distance or picking next object / typing new distance) takes a distance, or a point x,y on the
      // object to offset, as a click there would (tastatur-valg-01); mode LAYER expects Source/Current keyword, and
      // step 1 ("Click side to offset") expects a side point.
      return step === 0 && mode !== 'LAYER' && (!state.entityIds || state.entityIds.length === 0) ? 'number-or-point' : 'point';

    case 'CIRCLE':
      if (mode === 'TTR' && step === 2) return 'number-only';
      if (step === 1 && (!mode || mode === 'CR' || mode === 'CD')) return 'number-or-point';
      return 'point';

    case 'FILLET':
      if (mode === 'R') return 'number-only';
      return acceptsDirectFilletRadius(state) ? 'number-or-point' : 'point';

    case 'FILLETRAD':
      // Step 0 takes the radius of the next FILLET or a pick; a pick is a click, so a typed 8,5 is a number.
      return 'number-only';

    case 'CHAMFER':
      return mode === 'D1' || mode === 'D2' ? 'number-only' : 'point';

    case 'SCALE':
      if (step !== 1) return 'point';
      if (mode === 'REF_NEW_FIRST' || mode === 'REF_NEW_SECOND') return 'point';
      return 'number-or-point';

    case 'HATCH':
      // -HATCH P <pattern>: the scale and the angle take a number; a point goes on to the internal point (script-svar-01).
      return mode === 'WAIT_PAT_SCALE' || mode === 'WAIT_PAT_ANGLE' ? 'number-or-point' : 'point';

    case 'ROTATE':
      if (step !== 1) return 'point';
      if (mode === 'REF_BASE' || mode === 'REF_SECOND') return 'number-only';
      return 'number-or-point';

    case 'DIMEDIT':
      return step === 1 ? 'number-or-point' : 'point';
    case 'PLINE': {
      // Width, Halfwidth, Radius and Angle wait for one number; the Center choice's endpoint takes a point or an angle.
      const ask = state.plineAsk;
      if (ask === 'W0' || ask === 'W1' || ask === 'H0' || ask === 'H1' || ask === 'R' || ask === 'AN') return 'number-only';
      if (ask === 'CE_END') return 'number-or-point';
      return 'point';
    }

    case 'ELLIPSE':
      // Step 2 is the other axis; steps 3 and 4 are the start and end angle of an Arc (tegn-pline-ellipse-01).
      return step >= 2 || (step === 1 && mode?.startsWith('ISO')) ? 'number-or-point' : 'point';

    case 'POLYGON':
      if (step === 0 && mode !== 'EDGE' && mode !== 'CENTER') return 'number-only';
      if (step === 1 && mode !== 'EDGE') return 'number-or-point';
      return 'point';

    case 'ARC':
      return step === 2 && mode && ARC_NUM_OR_POINT_MODES.has(mode) ? 'number-or-point' : 'point';

    case '-ARRAY':
      return mode && ARRAY_NUMBER_MODES.has(mode) ? 'number-only' : 'point';

    case 'LENGTHEN':
      // WAIT_* steps expect ONLY one number (Delta/Percent/Total value).
      // Once a value is active (delta/percent/total), typed coordinates (9.5,0 or 9,5;0) pick objects
      // while plain numbers still update the active value.
      return state.mode?.startsWith('WAIT_') ? 'number-only' : 'point';

    case 'TEXT':
      // Height (step 2) and rotation (step 3) after the start point (tekst-i-drejet-ucs-01): one number, or a click
      // whose distance or direction from the start point gives it (TEXT_HEIGHT_STEP / TEXT_ROTATION_STEP).
      if (step === 2 || step === 3) return 'number-or-point';
      return step === 0 && mode === 'H' ? 'number-only' : 'point';

    case 'MTEXT':
      return 'point';

    case 'ARCTEXT':
      return step === 1 ? 'number-only' : 'point';

    case 'DIMLINEAR':
      return mode === 'R_ANGLE' ? 'number-only' : 'point';

    case 'SKETCHDIM':
      return step === 2 ? 'number-only' : 'point';

    case 'DONUT':
      return mode === 'IN' || mode === 'OUT' ? 'number-only' : 'point';

    case 'MLINE':
      return mode === 'WAIT_W' ? 'number-only' : 'point';

    case 'UCS':
      // ANG: the angle from the world X axis; ZROT: UCS Z, the turn of the current UCS (tekst-i-drejet-ucs-01).
      return mode === 'ANG' || mode === 'ZROT' ? 'number-only' : 'point';

    case 'XLINE':
      return mode === 'A_WAIT' ? 'number-only' : 'point';

    case 'DIVIDE':
    case 'MEASURE':
      return step === 1 && mode !== 'WAIT_BLK' ? 'number-only' : 'point';

    case 'PEDIT':
      return mode === 'W' ? 'number-only' : 'point';

    case 'PLACEBLOCK':
      return mode === 'ROTATE_INPUT' || mode === 'SCALE_INPUT' ? 'number-only' : 'point';

    // billede-placering-01: the corner is a point, then a width or the far corner (underlayPlacement.ts).
    case 'IMAGEATTACH':
    case 'PDFATTACH':
      if (mode === 'ROTATE_INPUT' || mode === 'SCALE_INPUT') return 'number-only';
      return step === 1 ? 'number-or-point' : 'point';

    case 'XATTACH':
      return mode === 'SCALE_INPUT' || mode === 'ROT_INPUT' ? 'number-only' : 'point';

    case 'SPIRAL':
      if (mode === 'TURNS') return 'number-only';
      if (step === 1 || step === 2) return 'number-or-point';
      return 'point';

    case 'CETRANSPARENCY':
      return 'number-only';

    case 'SKETCH':
      return mode === 'TOL' ? 'number-only' : 'point';

    case 'SYMOFFSET':
      return step === 0 ? 'number-only' : 'point';

    case 'SLOT':
      return mode === 'WAIT_W' || mode === 'WAIT_W_ARC' ? 'number-only' : 'point';

    case 'SLOTEQUAL':
      return (state.entityIds?.length ?? 0) > 0 ? 'number-only' : 'point';

    case 'HPGAPTOL':
      return 'number-only';

    case 'CALIBRATE':
      return step === 2 ? 'number-only' : 'point';

    case 'ISOPROJECT':
      return mode === 'CYLR' ? 'number-only' : 'point';

    case 'DOGBONE':
      return 'number-only';

    case 'KERFCOMP':
      return 'number-only';

    case 'FINDBLOCKS':
      return mode === 'TOL' ? 'number-only' : 'point';

    case 'SIMPLIFYCURVES':
      return mode === 'TOL' ? 'number-only' : 'point';

    case 'CANNOSCALE':
    case 'DIMSCALE':
      return 'number-only';

    default:
      if (DIM_CONSTRAINT_CMDS.has(name) && (state.entityIds?.length ?? 0) > 0 && mode !== 'PICK') {
        return 'number-only';
      }
      // Safe fallback for any future command: if its prompt asks for a number, protect it as number-only.
      return promptExpectsNumber(state.prompt) ? 'number-only' : 'point';
  }
}

/** Shared by Enter and the ghost. Retry only an otherwise rejected, coordinate-only input. */
export function resolveCommandComma<T extends { readings: CommaReading[]; refused: boolean }>(
  state: ActiveCommandState, saved: TypedCommaMode | null, run: (mode: TypedCommaMode) => T,
) {
  const first = run(saved ?? 'separator');
  const alternate = saved === 'decimal' && first.readings.some(r => r.as === 'rejected') ? run('separator') : undefined;
  const role = commandStepCommaRole(state);
  const decision = decideTypedComma(first.readings, saved, role, first.refused, !alternate || alternate.readings.some(r => r.as === 'point'));
  return { role, decision, trial: decision.kind === 'submit' && decision.asPoint && alternate ? alternate : first };
}
