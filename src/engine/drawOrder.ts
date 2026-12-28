/**
 * DRAWORDER: put the chosen objects in front of or behind everything (Front / Back), or just above or under other
 * objects (Above objects / Under objects) (tastatur-valg-01).
 *
 * The drawing shows objects in list order: a later object covers an earlier one. Front and Back move the chosen objects
 * to the end or the start of the list. Above and Under ask for reference objects and move the chosen objects to just
 * after the topmost or just before the lowest reference. The chosen objects keep their order among themselves.
 *
 * Objects on locked layers are not moved (as MOVE leaves them), and hidden objects cannot be clicked as references.
 * A locked object may be a reference, because it is not changed.
 */
import type { CadDocument, CadEntity } from '@core/types';
import { historyLine, historyLineCount } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export type DrawOrderPlace = 'front' | 'back' | 'above' | 'under';

type DrawOrderState = ActiveCommandState;

export const DRAWORDER_PROMPT = 'DRAWORDER Choose where the selected objects go [Front/Back/Above objects/Under objects]:';
export const DRAWORDER_SELECT_PROMPT = 'DRAWORDER Select the objects to move forward or back, then press Enter:';
export const DRAWORDER_ABOVE_PROMPT = 'DRAWORDER Click the objects the selection should lie on top of, then press Enter:';
export const DRAWORDER_UNDER_PROMPT = 'DRAWORDER Click the objects the selection should lie under, then press Enter:';

export const DRAWORDER_OPTIONS = [
  { label: 'Front', keyword: 'F' },
  { label: 'Back', keyword: 'B' },
  { label: 'Above objects', keyword: 'A' },
  { label: 'Under objects', keyword: 'U' },
];

export function readDrawOrderPlace(raw: string): DrawOrderPlace | null {
  const up = raw.trim().toUpperCase();
  if (up === 'F' || up === 'FRONT') return 'front';
  if (up === 'B' || up === 'BACK') return 'back';
  if (up === 'A' || up === 'ABOVE' || up === 'ABOVE OBJECTS') return 'above';
  if (up === 'U' || up === 'UNDER' || up === 'UNDER OBJECTS') return 'under';
  return null;
}

/**
 * The entity list with `ids` moved to the new place. For Above / Under, `refIds` are the reference objects (ids that
 * are also in `ids` are ignored); with no usable reference the list is returned unchanged.
 */
export function reorderEntities(
  entities: readonly CadEntity[],
  ids: ReadonlySet<string>,
  place: DrawOrderPlace,
  refIds: ReadonlySet<string> = new Set(),
): CadEntity[] {
  const moved = entities.filter((e) => ids.has(e.id));
  const rest = entities.filter((e) => !ids.has(e.id));
  if (place === 'front') return [...rest, ...moved];
  if (place === 'back') return [...moved, ...rest];
  let anchor = -1;
  for (let i = 0; i < rest.length; i++) {
    if (!refIds.has(rest[i].id)) continue;
    if (place === 'above') anchor = i;
    else if (anchor < 0) anchor = i;
  }
  if (anchor < 0) return [...entities];
  const at = place === 'above' ? anchor + 1 : anchor;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

export function drawOrderOptionState(ids: readonly string[]): DrawOrderState {
  return {
    name: 'DRAWORDER',
    step: 0,
    prompt: DRAWORDER_PROMPT,
    options: DRAWORDER_OPTIONS.map((o) => ({ ...o })),
    points: [],
    entityIds: [...ids],
  };
}

export function drawOrderSelectState(): DrawOrderState {
  return {
    name: 'DRAWORDER',
    step: -1,
    mode: 'SELECT',
    prompt: DRAWORDER_SELECT_PROMPT,
    options: [
      { label: 'Window', keyword: 'W' },
      { label: 'All', keyword: 'ALL' },
      { label: 'Done', keyword: 'DONE' },
    ],
    points: [],
    entityIds: [],
  };
}

export function isDrawOrderRefStep(state: Pick<ActiveCommandState, 'name' | 'mode'> | null): boolean {
  return Boolean(state && state.name === 'DRAWORDER' && (state.mode === 'ABOVE' || state.mode === 'UNDER'));
}

type DrawOrderResult = CommandActionResult;

function done(state: DrawOrderState, place: DrawOrderPlace, refIds?: ReadonlySet<string>): DrawOrderResult {
  const ids = new Set(state.entityIds ?? []);
  const logs = {
    front: 'DRAWORDER: Brought selected object(s) to front.',
    back: 'DRAWORDER: Sent selected object(s) to back.',
    above: historyLine('DRAWORDER: Put the selected objects on top of the objects you clicked.'),
    under: historyLine('DRAWORDER: Put the selected objects under the objects you clicked.'),
  };
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: reorderEntities(d.entities, ids, place, refIds) }),
    pushUndo: true,
    logs: [logs[place]],
  };
}

function refPrompt(state: DrawOrderState): string {
  return state.mode === 'ABOVE' ? DRAWORDER_ABOVE_PROMPT : DRAWORDER_UNDER_PROMPT;
}

function withRefs(state: DrawOrderState, add: readonly CadEntity[]): DrawOrderResult {
  const refs = new Set(state.refIds ?? []);
  for (const e of add) refs.add(e.id);
  return {
    nextState: { ...state, refIds: [...refs], prompt: refPrompt(state) },
    logs: [historyLineCount(
      refs.size,
      'DRAWORDER: 1 object to compare with. Click more, or press Enter.',
      'DRAWORDER: {count} objects to compare with. Click more, or press Enter.',
    )],
  };
}

export interface DrawOrderLookups {
  /** Visible objects of the active space, in drawing order. */
  visible: readonly CadEntity[];
  /** The selection before this command (for P). */
  previous?: ReadonlySet<string> | null;
}

/** Typed input at a DRAWORDER step. Returns null when the input is not for this module. */
export function handleDrawOrderInput(state: DrawOrderState, rawInput: string, look: DrawOrderLookups): DrawOrderResult | null {
  if (state.name !== 'DRAWORDER') return null;
  const up = rawInput.trim().toUpperCase();
  if (state.step === 0 && !state.mode) {
    const place = readDrawOrderPlace(up);
    if (!place) return null;
    if (place === 'front' || place === 'back') return done(state, place);
    const mode = place === 'above' ? 'ABOVE' : 'UNDER';
    const next: DrawOrderState = { ...state, step: 1, mode, refIds: [], options: [{ label: 'Done', keyword: 'DONE' }] };
    return { nextState: { ...next, prompt: refPrompt(next) } };
  }
  if (!isDrawOrderRefStep(state)) return null;
  const own = new Set(state.entityIds ?? []);
  const others = look.visible.filter((e) => !own.has(e.id));
  if (!up || up === 'DONE' || up === 'D') {
    const refs = new Set(state.refIds ?? []);
    if (refs.size === 0) {
      return { nextState: state, logs: [historyLine('DRAWORDER: Click at least one object that is not selected, or press Esc.')] };
    }
    return done(state, state.mode === 'ABOVE' ? 'above' : 'under', refs);
  }
  if (up === 'L' || up === 'LAST') {
    const last = others[others.length - 1];
    if (!last) return { nextState: state, logs: [historyLine('DRAWORDER: Click at least one object that is not selected, or press Esc.')] };
    return withRefs(state, [last]);
  }
  if (up === 'P' || up === 'PREVIOUS') {
    const prev = others.filter((e) => look.previous?.has(e.id));
    if (prev.length === 0) return { nextState: state, logs: [historyLine('DRAWORDER: There is no previous selection. Click the objects, or type L or ALL.')] };
    return withRefs(state, prev);
  }
  if (up === 'ALL') {
    if (others.length === 0) return { nextState: state, logs: [historyLine('DRAWORDER: Click at least one object that is not selected, or press Esc.')] };
    return withRefs(state, others);
  }
  return null;
}

/** A click (or typed x,y) at the reference step. `picked` is the object under the point, or null. */
export function handleDrawOrderPick(state: DrawOrderState, picked: CadEntity | null): DrawOrderResult | null {
  if (!isDrawOrderRefStep(state)) return null;
  if (!picked) return { nextState: state, logs: [historyLine('DRAWORDER: No object there. Click an object, or press Enter when done.')] };
  if ((state.entityIds ?? []).includes(picked.id)) {
    return { nextState: state, logs: [historyLine('DRAWORDER: That object is one of the selected objects. Click another object.')] };
  }
  return withRefs(state, [picked]);
}
