/**
 * -ARRAY (array-fra-script-01): the Array command with typed prompts, for the command line, scripts and LISP.
 *
 * Select objects (click, L, P, ALL, W, C), then the type: R asks rows, columns, row distance and column distance; PO
 * asks the center, the number of items, the angle to fill and whether the copies turn; PA asks the path curve,
 * Count or Distance, the value and whether the copies follow the path. Enter takes the value in <…>, the same first
 * values as the Array panel (ARRAY_DEFAULTS). The array itself comes from buildArrayCreation, exactly as from the
 * panel: associative (ARRAYEDIT), one undo step, nothing left selected and the sources as the Previous set. Rows and
 * columns follow the current UCS there.
 *
 * ARRAY and the Ribbon button keep opening the panel. In a script or LISP, ARRAY, ARRAYRECT, ARRAYPOLAR and ARRAYPATH
 * use these prompts instead, since a script cannot fill in a panel (ARRAYRECT, ARRAYPOLAR and ARRAYPATH skip the
 * type question).
 */
import type { Point2D } from '@geom/index';
import {
  ARRAY_DEFAULTS,
  defaultArraySpacing,
  type ArrayCreateSpec,
} from '@core/arrayCreate';
import { buildArrayCreationWithLinks } from './copySelection';
import { CadDocument, CadEntity, isEntityLocked, isEntityVisible, parseCadInput, parseCommandNumber, pickBestEntity } from '@core/index';
import { historyLine } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult, CommandOptionChip } from './commandRunner';

export const ARRAY_CLI_CMD = '-ARRAY';

/** The type an ARRAY word asks for in a script: ARRAYRECT → R, ARRAYPOLAR → PO, ARRAYPATH → PA, else the question. */
export type ArrayPreset = 'R' | 'PO' | 'PA';

const PRESET_MARK = 'preset:';
const PATH_MARK = 'path:';
const PATH_TYPES = new Set<CadEntity['type']>(['line', 'polyline', 'arc', 'circle', 'spline']);

// The words on the buttons: Danish in labelDa, the other languages under option:-ARRAY::<label> in the UI catalog.
const TYPE_OPTIONS: CommandOptionChip[] = [
  { label: 'Rectangular', labelDa: 'Rektangulær', keyword: 'R' },
  { label: 'Polar', labelDa: 'Polær', keyword: 'PO' },
  { label: 'Path', labelDa: 'Sti', keyword: 'PA' },
];
const YES_NO: CommandOptionChip[] = [
  { label: 'Yes', labelDa: 'Ja', keyword: 'Y' },
  { label: 'No', labelDa: 'Nej', keyword: 'N' },
];
const METHOD_OPTIONS: CommandOptionChip[] = [
  { label: 'Count', labelDa: 'Antal', keyword: 'C' },
  { label: 'Distance', labelDa: 'Afstand', keyword: 'D' },
];

/** The preset an ARRAY word gives in a script, from the word as written (`_ARRAYPOLAR`, `.ARRAYPATH` …). */
export function scriptArrayPreset(token: string): ArrayPreset | undefined {
  const word = token.trim().toUpperCase().replace(/^'?[_.-]*/, '');
  return word === 'ARRAYRECT' ? 'R' : word === 'ARRAYPOLAR' ? 'PO' : word === 'ARRAYPATH' ? 'PA' : undefined;
}

/**
 * Start -ARRAY. With objects selected (noun-first) it goes straight to the type, else it asks for the objects first.
 */
export function startArrayPrompts(doc: CadDocument, selectedIds: ReadonlySet<string>, preset?: ArrayPreset): CommandActionResult {
  const usable = doc.entities.filter((e) => selectedIds.has(e.id) && !isEntityLocked(e, doc)).map((e) => e.id);
  if (usable.length === 0) {
    return {
      nextState: {
        name: ARRAY_CLI_CMD,
        step: -1,
        mode: 'SELECT',
        prompt: '-ARRAY Select objects (click to pick, Enter when done):',
        options: [{ label: 'Done', keyword: 'DONE' }],
        points: [],
        entityIds: [],
        ...(preset ? { pendingText: PRESET_MARK + preset } : {}),
      },
    };
  }
  return { nextState: afterType(doc, usable, preset) };
}

/** The selection step is finished: go on with the type that was chosen with the command word, if any. */
export function arrayObjectsPicked(state: ActiveCommandState, doc: CadDocument, chosen: ReadonlySet<string>): CommandActionResult {
  const preset = state.pendingText?.startsWith(PRESET_MARK) ? (state.pendingText.slice(PRESET_MARK.length) as ArrayPreset) : undefined;
  return startArrayPrompts(doc, chosen, preset);
}

function base(sources: readonly string[], mode: string, prompt: string, options: CommandOptionChip[] = []): ActiveCommandState {
  return { name: ARRAY_CLI_CMD, step: 0, mode, prompt, options, points: [], entityIds: [...sources] };
}

function afterType(doc: CadDocument, sources: readonly string[], preset?: ArrayPreset): ActiveCommandState {
  if (preset === 'R') return rowsState(sources);
  if (preset === 'PO') return centerState(sources);
  if (preset === 'PA') return pathState(sources);
  return base(sources, 'TYPE', '-ARRAY Enter array type [Rectangular/POlar/PAth] <Rectangular>:', TYPE_OPTIONS);
}

const rowsState = (sources: readonly string[]) =>
  base(sources, 'R_ROWS', `-ARRAY Enter the number of rows <${ARRAY_DEFAULTS.rows}>:`);
const centerState = (sources: readonly string[]) => base(sources, 'PO_CENTER', '-ARRAY Specify center point of array:');
const pathState = (sources: readonly string[]) =>
  base(sources, 'PA_PATH', '-ARRAY Select the path curve (line, arc, circle, polyline or spline):');

/** A count typed at a prompt: Enter = the default; else a whole number in [min, max], or null. */
function readCount(text: string, fallback: number, min: number, max: number): number | null {
  if (!text) return fallback;
  const parsed = parseCommandNumber(text);
  if (parsed === null || !Number.isInteger(parsed)) return null;
  return parsed >= min && parsed <= max ? parsed : null;
}

/** A distance typed at a prompt, in the drawing units (6-3/4 in inches): Enter = the default; 0 is refused. */
function readDistance(text: string, fallback: number): number | null {
  if (!text) return fallback;
  const parsed = parseCadInput(text);
  return parsed.kind === 'number' && Number.isFinite(parsed.value) && parsed.value !== 0 ? parsed.value : null;
}

function readYesNo(upper: string, fallback: boolean): boolean | null {
  if (!upper) return fallback;
  if (upper === 'Y' || upper === 'YES') return true;
  if (upper === 'N' || upper === 'NO') return false;
  return null;
}

const wholeNumber = (min: number, max: number) =>
  historyLine('-ARRAY: Enter a whole number from {min} to {max}, or press Enter for the value in <>.', { min, max });

function commit(state: ActiveCommandState, doc: CadDocument, spec: ArrayCreateSpec): CommandActionResult {
  const ids = new Set(state.entityIds ?? []);
  if (spec.kind === 'path') ids.add(spec.pathEntityId);
  const made = buildArrayCreationWithLinks(doc, ids, spec);
  if ('error' in made) return { nextState: null, logs: [made.error] };
  if (made.copies === 0) {
    return { nextState: null, logs: [historyLine('-ARRAY: No copies fit with these values, so nothing was made.')] };
  }
  return {
    nextState: null,
    docPatch: made.docPatch,
    pushUndo: true,
    undoLabel: made.undoLabel,
    selection: made.selection,
    executed: true,
    logs: made.logs,
  };
}

/** Typed input for the -ARRAY steps after the objects are selected; null for any other command or step. */
export function handleArrayPromptInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
  pickTol: number,
): CommandActionResult | null {
  if (state.name !== ARRAY_CLI_CMD || !state.mode || state.mode.startsWith('SELECT')) return null;
  const text = rawInput.trim();
  const upper = text.toUpperCase();
  const sources = state.entityIds ?? [];
  const nums = state.numbers ?? [];
  const spacing = defaultArraySpacing(doc.settings.units);

  switch (state.mode) {
    case 'TYPE': {
      if (!upper || upper === 'R' || upper === 'RECT' || upper === 'RECTANGULAR') return { nextState: rowsState(sources) };
      if (upper === 'P' || upper === 'PO' || upper === 'POLAR') return { nextState: centerState(sources) };
      if (upper === 'PA' || upper === 'PATH') return { nextState: pathState(sources) };
      return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Type R (rectangular), PO (polar) or PA (path), or press Enter for rectangular.')] };
    }
    case 'R_ROWS': {
      const rows = readCount(text, ARRAY_DEFAULTS.rows, 1, 100);
      if (rows === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, wholeNumber(1, 100)] };
      return { nextState: { ...base(sources, 'R_COLS', `-ARRAY Enter the number of columns <${ARRAY_DEFAULTS.cols}>:`), numbers: [rows] } };
    }
    case 'R_COLS': {
      const cols = readCount(text, ARRAY_DEFAULTS.cols, 1, 100);
      if (cols === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, wholeNumber(1, 100)] };
      if (cols * (nums[0] ?? 1) < 2) {
        return { nextState: state, logs: [historyLine('-ARRAY: Rows × columns must give at least 2 items. Enter more columns.')] };
      }
      return { nextState: { ...base(sources, 'R_ROWSP', `-ARRAY Enter the distance between rows <${spacing}>:`), numbers: [nums[0] ?? 1, cols] } };
    }
    case 'R_ROWSP': {
      const rowSp = readDistance(text, spacing);
      if (rowSp === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Enter a distance that is not 0. A negative distance goes the other way.')] };
      return { nextState: { ...base(sources, 'R_COLSP', `-ARRAY Enter the distance between columns <${spacing}>:`), numbers: [nums[0] ?? 1, nums[1] ?? 1, rowSp] } };
    }
    case 'R_COLSP': {
      const colSp = readDistance(text, spacing);
      if (colSp === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Enter a distance that is not 0. A negative distance goes the other way.')] };
      return commit(state, doc, { kind: 'rect', rows: nums[0] ?? 1, cols: nums[1] ?? 1, rowSp: nums[2] ?? spacing, colSp });
    }
    case 'PO_CENTER': {
      const parsed = parseCadInput(text, null, cursorWorld, doc.ucs);
      if (parsed.kind === 'point') return handleArrayPromptPoint(state, parsed.point, doc, pickTol);
      return { nextState: state, logs: [historyLine('-ARRAY: Click the center or type it as x,y.')] };
    }
    case 'PO_COUNT': {
      const count = readCount(text, ARRAY_DEFAULTS.polarCount, 2, 360);
      if (count === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, wholeNumber(2, 360)] };
      return {
        nextState: { ...base(sources, 'PO_FILL', `-ARRAY Specify the angle to fill, negative for clockwise <${ARRAY_DEFAULTS.fillDeg}>:`), points: state.points, numbers: [count] },
      };
    }
    case 'PO_FILL': {
      const fill = text ? parseCommandNumber(text, true) : ARRAY_DEFAULTS.fillDeg;
      if (fill === null || !Number.isFinite(fill) || fill === 0 || Math.abs(fill) > 360) {
        return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Enter an angle from -360 to 360 that is not 0.')] };
      }
      return {
        nextState: {
          ...base(sources, 'PO_ROTATE', `-ARRAY Rotate arrayed objects? [Yes/No] <${ARRAY_DEFAULTS.rotateItems ? 'Yes' : 'No'}>:`, YES_NO),
          points: state.points,
          numbers: [nums[0] ?? ARRAY_DEFAULTS.polarCount, fill],
        },
      };
    }
    case 'PO_ROTATE': {
      const rotateItems = readYesNo(upper, ARRAY_DEFAULTS.rotateItems);
      if (rotateItems === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Type Y (yes) or N (no).')] };
      const center = state.points[0];
      if (!center) return { nextState: centerState(sources) };
      return commit(state, doc, { kind: 'polar', center, count: nums[0] ?? ARRAY_DEFAULTS.polarCount, fillDeg: nums[1] ?? ARRAY_DEFAULTS.fillDeg, rotateItems });
    }
    case 'PA_PATH': {
      if (upper === 'L' || upper === 'LAST') {
        const own = new Set(sources);
        const last = [...doc.entities].reverse().find((e) => !own.has(e.id) && PATH_TYPES.has(e.type) && isEntityVisible(e, doc));
        if (last) return pathPicked(sources, last);
        return { nextState: state, logs: [historyLine('-ARRAY: There is no line, arc, circle, polyline or spline to use as the path.')] };
      }
      const parsed = parseCadInput(text, null, cursorWorld, doc.ucs);
      if (parsed.kind === 'point') return handleArrayPromptPoint(state, parsed.point, doc, pickTol);
      return { nextState: state, logs: [historyLine('-ARRAY: Click the path, or type a point on it as x,y. L takes the last curve drawn.')] };
    }
    case 'PA_METHOD': {
      const byDistance = upper === 'D' || upper === 'DISTANCE';
      if (upper && !byDistance && upper !== 'C' && upper !== 'COUNT') {
        return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Type C (count) or D (distance), or press Enter for count.')] };
      }
      return {
        nextState: {
          ...base(sources, 'PA_VALUE', byDistance
            ? `-ARRAY Enter the distance between items <${ARRAY_DEFAULTS.pathValue}>:`
            : `-ARRAY Enter the number of items along the path <${ARRAY_DEFAULTS.pathValue}>:`),
          pendingText: state.pendingText,
          numbers: [byDistance ? 1 : 0],
        },
      };
    }
    case 'PA_VALUE': {
      const byDistance = nums[0] === 1;
      const value = byDistance ? readDistance(text, ARRAY_DEFAULTS.pathValue) : readCount(text, ARRAY_DEFAULTS.pathValue, 2, 1000);
      if (value === null || value < 0) {
        return {
          nextState: state,
          logs: [`Invalid input "${text}" for -ARRAY.`, byDistance ? historyLine('-ARRAY: Enter a distance greater than 0.') : wholeNumber(2, 1000)],
        };
      }
      return {
        nextState: {
          ...base(sources, 'PA_ALIGN', `-ARRAY Align items to the path? [Yes/No] <${ARRAY_DEFAULTS.pathAlign ? 'Yes' : 'No'}>:`, YES_NO),
          pendingText: state.pendingText,
          numbers: [nums[0] ?? 0, value],
        },
      };
    }
    case 'PA_ALIGN': {
      const align = readYesNo(upper, ARRAY_DEFAULTS.pathAlign);
      if (align === null) return { nextState: state, logs: [`Invalid input "${text}" for -ARRAY.`, historyLine('-ARRAY: Type Y (yes) or N (no).')] };
      const pathEntityId = state.pendingText?.startsWith(PATH_MARK) ? state.pendingText.slice(PATH_MARK.length) : '';
      return commit(state, doc, {
        kind: 'path',
        pathEntityId,
        mode: nums[0] === 1 ? 'distance' : 'count',
        value: nums[1] ?? ARRAY_DEFAULTS.pathValue,
        align,
      });
    }
    default:
      return null;
  }
}

function pathPicked(sources: readonly string[], path: CadEntity): CommandActionResult {
  return {
    nextState: {
      ...base(sources, 'PA_METHOD', '-ARRAY Enter method [Count/Distance] <Count>:', METHOD_OPTIONS),
      pendingText: PATH_MARK + path.id,
    },
    logs: [historyLine('-ARRAY: Path: {type} on layer {layer}.', { type: path.type.toUpperCase(), layer: path.layer })],
  };
}

/** A click (or a typed point) at the center or path step; null for any other command or step. */
export function handleArrayPromptPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (state.name !== ARRAY_CLI_CMD) return null;
  const sources = state.entityIds ?? [];
  if (state.mode === 'PO_CENTER') {
    return {
      nextState: { ...base(sources, 'PO_COUNT', `-ARRAY Enter the number of items in the array <${ARRAY_DEFAULTS.polarCount}>:`), points: [worldPt] },
    };
  }
  if (state.mode === 'PA_PATH') {
    const own = new Set(sources);
    const hit = pickBestEntity(doc, worldPt, pickTol, (e) => PATH_TYPES.has(e.type) && isEntityVisible(e, doc) && !own.has(e.id));
    if (!hit) {
      const onSource = pickBestEntity(doc, worldPt, pickTol, (e) => own.has(e.id));
      return {
        nextState: state,
        logs: [onSource
          ? historyLine('-ARRAY: That is one of the objects being arrayed. Pick another curve as the path.')
          : historyLine('-ARRAY: No line, arc, circle, polyline or spline there. Click the path, or type a point on it.')],
      };
    }
    return pathPicked(sources, hit);
  }
  // Every other step waits for typed values: a click there changes nothing.
  return state.mode && !state.mode.startsWith('SELECT') ? { nextState: state } : null;
}

/** The center and path steps take a point or a pick; the other -ARRAY steps are typed values. */
export function isArrayPromptPickStep(state: ActiveCommandState | null): boolean {
  return state?.name === ARRAY_CLI_CMD && state.mode === 'PA_PATH';
}
