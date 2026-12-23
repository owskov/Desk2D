/**
 * SKETCHDIM (Preview, Parametric tab): Inventor-style sketch dimensions on lines and straight polyline edges.
 *
 *   PICK  — click a line or polyline edge (noun-first: a selected line skips this step, a selected polyline limits it)
 *   PLACE — a ghost dimension follows the cursor; Aligned / Horizontal / Vertical chips switch the measured direction;
 *           a click (OSNAP applies) fixes the dimension line
 *   VALUE — a value box sits in the dimension text; Enter applies the typed number / variable / formula (or keeps the
 *           measured length), the existing parametric solver moves the geometry and the tool returns to PICK
 *
 * Each placed dimension is one Undo step. Esc cancels the dimension in progress and ends the tool.
 * The model lives in `libs/parametric/sketchDimension.ts`; this file is only the command-line / canvas state machine.
 */
import type { Point2D } from '@geom/index';
import { createId, isEntityLocked, isEntityVisible, type CadDocument, type CadEntity } from '@core/index';
import {
  applySketchDimension,
  buildSketchDimension,
  constraintKindName,
  exactValueText,
  measureSketchEdge,
  paramLang,
  paramMsg,
  pickSketchEdge,
  refreshSketchEdge,
  sketchDimConstraintKind,
  sketchDimensionTextPoint,
  sketchEdgeOf,
  type SketchDimOrientation,
  type SketchEdge,
} from '@parametric/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const SKETCHDIM = 'SKETCHDIM';

/** Command state of SKETCHDIM (stored on `ActiveCommandState.sketchDim`). */
export interface SketchDimPayload {
  orient: SketchDimOrientation;
  /** Noun-first polyline: only its edges can be picked. */
  only?: string[];
  edge?: SketchEdge;
  /** Dimension-line point (VALUE step). */
  place?: Point2D;
  /** Length measured when the dimension line was placed (the value Enter keeps). */
  measured?: number;
  /** Last value error, shown in the value box. */
  error?: string | null;
}

const ORIENT_KEYWORDS: Record<string, SketchDimOrientation> = {
  A: 'aligned', ALIGNED: 'aligned', JUSTERET: 'aligned', J: 'aligned',
  H: 'horizontal', HORIZONTAL: 'horizontal', VANDRET: 'horizontal',
  V: 'vertical', VERTICAL: 'vertical', LODRET: 'vertical', L: 'vertical',
};

function orientName(o: SketchDimOrientation): string {
  return paramMsg(o === 'horizontal' ? 'sdHorizontal' : o === 'vertical' ? 'sdVertical' : 'sdAligned');
}

function orientOptions(): ActiveCommandState['options'] {
  return [
    { label: paramMsg('sdChipAligned'), keyword: 'ALIGNED' },
    { label: paramMsg('sdChipHorizontal'), keyword: 'HORIZONTAL' },
    { label: paramMsg('sdChipVertical'), keyword: 'VERTICAL' },
  ];
}

function pickState(only?: string[], orient: SketchDimOrientation = 'aligned'): ActiveCommandState {
  return {
    name: SKETCHDIM,
    step: 0,
    mode: 'PICK',
    prompt: paramMsg(only?.length ? 'sdPickInSelection' : 'sdPick'),
    options: [],
    points: [],
    entityIds: only ? [...only] : [],
    sketchDim: { orient, ...(only?.length ? { only: [...only] } : {}) },
  };
}

function placeState(edge: SketchEdge, requested: SketchDimOrientation, only?: string[]): ActiveCommandState {
  // A horizontal or vertical dimension that would measure 0 on this edge (e.g. Vertical on a flat edge) falls back
  // to Aligned, so the box never proposes a length the tool then refuses.
  const length = Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y);
  const orient = requested !== 'aligned' && measureSketchEdge(edge, requested) <= length * 1e-6 ? 'aligned' : requested;
  return {
    name: SKETCHDIM,
    step: 1,
    mode: 'PLACE',
    prompt: paramMsg('sdPlace', { orient: orientName(orient) }),
    options: orientOptions(),
    points: [],
    entityIds: [edge.entityId],
    sketchDim: { orient, edge, ...(only?.length ? { only } : {}) },
  };
}

function valueState(doc: CadDocument, payload: SketchDimPayload & { edge: SketchEdge }, place: Point2D): ActiveCommandState {
  const live = refreshSketchEdge(doc, payload.edge) ?? payload.edge;
  const measured = measureSketchEdge(live, payload.orient);
  const prec = doc.settings.precision;
  return {
    name: SKETCHDIM,
    step: 2,
    mode: 'VALUE',
    prompt: paramMsg('sdValue', { val: measured.toFixed(prec) }),
    options: [{ label: paramMsg('sdChipDriven'), keyword: 'DRIVEN' }],
    points: [],
    entityIds: [live.entityId],
    numbers: [measured],
    sketchDim: { ...payload, edge: live, place, measured, error: null },
  };
}

function sketchable(e: CadEntity): boolean {
  return e.type === 'line' || (e.type === 'polyline' && e.vertices.length >= 2);
}

/** Start SKETCHDIM: verb-first (pick an edge) or noun-first on one selected line / polyline. */
export function tryStartSketchDim(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  if (cmd !== SKETCHDIM) return null;
  if (doc.activeTraceId) return { nextState: null, logs: [paramMsg('traceBlocked', { cmd })] };
  if (doc.activeSpace !== 'model') return { nextState: null, logs: [paramMsg('pickNeedsModel')] };
  const selected = doc.entities.filter((e) => selectedIds.has(e.id) && isEntityVisible(e, doc));
  if (selected.length === 1 && sketchable(selected[0]) && !isEntityLocked(selected[0], doc)) {
    const e = selected[0];
    if (e.type === 'line') {
      const edge = sketchEdgeOf(e);
      if (edge && edge !== 'arcSegment' && Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y) > 0) {
        return { nextState: placeState(edge, 'aligned'), selection: new Set() };
      }
    }
    if (e.type === 'polyline') return { nextState: pickState([e.id]) };
  }
  return { nextState: pickState(), ...(selectedIds.size > 0 ? { selection: new Set<string>() } : {}) };
}

function pickFailure(reason: string): string {
  switch (reason) {
    case 'unsupported': return paramMsg('sdUnsupported');
    case 'notSelected': return paramMsg('sdNotInSelection');
    case 'arcSegment': return paramMsg('sdArcSegment');
    case 'locked': return `${SKETCHDIM}: ${paramMsg('sdLocked')}`;
    case 'tooShort': return paramMsg('sdTooShort');
    default: return paramMsg('sdNoEdge');
  }
}

export function tryHandleSketchDimPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (state.name !== SKETCHDIM) return null;
  const payload: SketchDimPayload = state.sketchDim ?? { orient: 'aligned' };
  if (state.step === 0) {
    const only = payload.only?.length ? new Set(payload.only) : undefined;
    const picked = pickSketchEdge(doc, pt, pickTol, only);
    if (!picked.edge) return { nextState: state, logs: [pickFailure(picked.reason)] };
    return { nextState: placeState(picked.edge, payload.orient, payload.only) };
  }
  if (state.step === 1 && payload.edge) {
    return { nextState: valueState(doc, { ...payload, edge: payload.edge }, pt) };
  }
  return { nextState: state, logs: [paramMsg('sdValueWait')] };
}

/** Apply the value step (typed value, Enter = measured value, or DRIVEN). */
function applyValue(state: ActiveCommandState, raw: string, doc: CadDocument, asDriven: boolean): CommandActionResult {
  const payload = state.sketchDim;
  if (!payload?.edge || !payload.place) return { nextState: pickState() };
  const edge = payload.edge;
  const place = payload.place;
  const orient = payload.orient;
  const measured = payload.measured ?? measureSketchEdge(edge, orient);
  const expression = raw.trim() === '' ? exactValueText(measured) : raw.trim();
  const ids = { dimId: createId(), constraintId: createId('con') };
  const lang = paramLang();
  const trial = applySketchDimension(doc, edge, orient, place, expression, { ...ids, asDriven, lang });
  if (trial.status === 'failed') {
    const message = trial.message ?? paramMsg('dcBadOrConflict');
    return {
      nextState: { ...state, sketchDim: { ...payload, error: message } },
      logs: [paramMsg('sdFailed', { msg: message })],
    };
  }
  const what = constraintKindName(sketchDimConstraintKind(orient));
  const shown = Number.isFinite(Number(expression))
    ? String(Number(Number(expression).toFixed(Math.max(0, Math.min(8, doc.settings.precision)))))
    : expression;
  return {
    // Every new dimension starts Aligned again; a chosen direction applies only to the dimension it was chosen for.
    nextState: pickState(),
    docPatch: (d) => {
      const res = applySketchDimension(d, edge, orient, place, expression, { ...ids, asDriven, lang });
      return res.status === 'failed' ? d : res.doc;
    },
    preSolved: true,
    pushUndo: true,
    undoLabel: SKETCHDIM,
    selection: new Set(),
    logs: [
      trial.status === 'driven'
        ? paramMsg('sdDrivenApplied', { msg: trial.message ?? paramMsg('sdAddedDriven') })
        : paramMsg('sdApplied', { what, v: shown }),
    ],
  };
}

export function tryHandleSketchDimInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  if (state.name !== SKETCHDIM) return null;
  const raw = rawInput.trim();
  const kw = raw.toUpperCase();
  const payload: SketchDimPayload = state.sketchDim ?? { orient: 'aligned' };
  if (kw === 'CANCEL' || kw === 'ANNULLER') return { nextState: null, logs: [paramMsg('cmdCancelled', { cmd: SKETCHDIM })] };
  if (state.step === 0) {
    if (kw === '') return { nextState: null, logs: [paramMsg('cmdFinished', { cmd: SKETCHDIM })] };
    const orient = ORIENT_KEYWORDS[kw];
    if (orient) return { nextState: { ...state, sketchDim: { ...payload, orient } } };
    return { nextState: state, logs: [paramMsg('sdNoEdge')] };
  }
  if (state.step === 1) {
    const orient = ORIENT_KEYWORDS[kw];
    if (orient && payload.edge) return { nextState: placeState(payload.edge, orient, payload.only) };
    if (kw === '' || kw === 'BACK') return { nextState: pickState(payload.only, payload.orient) };
    return { nextState: state, logs: [paramMsg('sdPlace', { orient: orientName(payload.orient) })] };
  }
  if (kw === 'BACK' && payload.edge) return { nextState: placeState(payload.edge, payload.orient, payload.only) };
  return applyValue(state, raw, doc, kw === 'DRIVEN');
}

/** The ghost dimension of the PLACE (at the cursor) and VALUE (at the placed line) steps. */
function ghostDimension(state: ActiveCommandState, doc: CadDocument, at: Point2D | null): CadEntity | null {
  const payload = state.sketchDim;
  if (!payload?.edge) return null;
  const place = state.step === 2 ? payload.place : at;
  if (!place) return null;
  const edge = refreshSketchEdge(doc, payload.edge);
  if (!edge) return null;
  return buildSketchDimension(doc, edge, payload.orient, place, 'sketchdim-ghost');
}

export function tryComputeSketchDimPreview(
  state: ActiveCommandState,
  cursor: Point2D | null,
  doc: CadDocument,
  viewZoom?: number,
): CommandPreview | null {
  if (state.name !== SKETCHDIM) return null;
  const preview: CommandPreview = { entities: [], rubberBands: [] };
  if (state.step === 0) {
    if (!cursor) return preview;
    const zoom = viewZoom && viewZoom > 0 ? viewZoom : doc.camera.zoom;
    const only = state.sketchDim?.only?.length ? new Set(state.sketchDim.only) : undefined;
    const picked = pickSketchEdge(doc, cursor, 8 / Math.max(zoom, 1e-12), only);
    if (picked.edge) preview.rubberBands.push({ p1: picked.edge.p, p2: picked.edge.q, color: '#38bdf8' });
    return preview;
  }
  const ghost = ghostDimension(state, doc, cursor);
  if (ghost) preview.entities.push(ghost);
  const edge = state.sketchDim?.edge;
  if (edge) preview.rubberBands.push({ p1: edge.p, p2: edge.q, color: '#38bdf8' });
  return preview;
}

/** World point of the value box in the VALUE step (the middle of the placed dimension text), or null. */
export function sketchDimValueAnchor(state: ActiveCommandState | null, doc: CadDocument): Point2D | null {
  if (!state || state.name !== SKETCHDIM || state.step !== 2) return null;
  const ghost = ghostDimension(state, doc, null);
  return ghost && ghost.type === 'dimension' ? sketchDimensionTextPoint(ghost) : null;
}
