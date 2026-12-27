/**
 * SKETCHDIM (Preview, Parametric tab): Inventor-style sketch dimensions on lines, polyline edges, circles, arcs and
 * curved polyline segments, and angles between two straight edges.
 *
 *   PICK  — click a line, polyline edge, circle, arc or curved polyline segment (noun-first: one selected line, circle
 *           or arc skips this step, two selected lines start an angle, a selected polyline limits the pick)
 *   PLACE — a ghost dimension follows the cursor. Edges: Aligned / Horizontal / Vertical chips switch the measured
 *           direction, and Angle asks for a second straight edge. Circles and arcs: Radius /
 *           Diameter chips. Angles: the mouse chooses the quadrant. A click (OSNAP applies) fixes the dimension
 *   VALUE — a value box sits in the dimension text; Enter applies the typed number / variable / formula (or keeps the
 *           measured value), the existing parametric solver moves the geometry and the tool returns to PICK. A
 *           conflict names the rule in the way, outlines it in red and offers Add as driven
 *
 * Each placed dimension is one Undo step. Esc in the value box goes back to PICK; Esc in PICK ends the tool.
 * The model lives in `libs/parametric/sketchDimension.ts`; this file is only the command-line / canvas state machine.
 */
import type { Point2D } from '@geom/index';
import { createId, isEntityLocked, isEntityVisible, isTypedCommaModeActive, parseCommandNumber, type CadDocument, type CadEntity } from '@core/index';
import {
  applySketchTarget,
  buildSketchTargetDimension,
  constraintKindName,
  exactValueText,
  measureSketchEdge,
  measureSketchTarget,
  paramLang,
  paramMsg,
  pickSketchEdge,
  pickSketchTarget,
  refreshSketchRound,
  refreshSketchTarget,
  sketchAngleSigns,
  sketchConflictBands,
  sketchDimensionTextPoint,
  sketchEdgeOf,
  sketchEdgesMakeAngle,
  sketchRoundBands,
  sketchRoundOf,
  sketchTargetAwayPoint,
  sketchTargetKind,
  type SketchDimOrientation,
  type SketchEdge,
  type SketchRadialKind,
  type SketchRound,
  type SketchTarget,
} from '@parametric/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { annotationLayerFor, dimLayerNote, dimLayerOutcome } from '@core/annotationLayer';

export const SKETCHDIM = 'SKETCHDIM';

/** Command state of SKETCHDIM (stored on `ActiveCommandState.sketchDim`). */
export interface SketchDimPayload {
  orient: SketchDimOrientation;
  /** Noun-first polyline: only its edges can be picked. */
  only?: string[];
  /** Straight edge being dimensioned (length), or ray 1 of an angle. */
  edge?: SketchEdge;
  /** Circle, arc or curved polyline segment being dimensioned. */
  round?: SketchRound;
  radial?: SketchRadialKind;
  /** Second edge of an angle (`edge` is the first). */
  edge2?: SketchEdge;
  /** Sides of the two edges that the angle's sector lies on (fixed by the placing click). */
  signs?: [1 | -1, 1 | -1];
  /** Dimension-line point (VALUE step). */
  place?: Point2D;
  /** Value measured when the dimension was placed (the value Enter keeps). */
  measured?: number;
  /** Last value error, shown in the value box. */
  error?: string | null;
  /** Rules in the way of the last typed value (outlined in red on the drawing). */
  blockers?: string[];
}

const ORIENT_KEYWORDS: Record<string, SketchDimOrientation> = {
  A: 'aligned', ALIGNED: 'aligned', JUSTERET: 'aligned', J: 'aligned',
  H: 'horizontal', HORIZONTAL: 'horizontal', VANDRET: 'horizontal',
  V: 'vertical', VERTICAL: 'vertical', LODRET: 'vertical', L: 'vertical',
};

const RADIAL_KEYWORDS: Record<string, SketchRadialKind> = {
  R: 'radius', RADIUS: 'radius',
  D: 'diameter', DIAMETER: 'diameter', 'Ø': 'diameter', DIA: 'diameter',
};

const HOVER_COLOR = '#38bdf8';
const SECOND_EDGE_COLOR = '#f59e0b';

function orientName(o: SketchDimOrientation): string {
  return paramMsg(o === 'horizontal' ? 'sdHorizontal' : o === 'vertical' ? 'sdVertical' : 'sdAligned');
}

function orientOptions() {
  return [
    { label: paramMsg('sdChipAligned'), keyword: 'ALIGNED' },
    { label: paramMsg('sdChipHorizontal'), keyword: 'HORIZONTAL' },
    { label: paramMsg('sdChipVertical'), keyword: 'VERTICAL' },
  ];
}

function radialOptions(): ActiveCommandState['options'] {
  return [
    { label: paramMsg('sdChipRadius'), keyword: 'RADIUS' },
    { label: paramMsg('sdChipDiameter'), keyword: 'DIAMETER' },
  ];
}

/** The target of a PLACE / VALUE payload (with the angle's sides from `signs`, or a provisional side). */
export function sketchDimTarget(payload: SketchDimPayload | undefined, signs?: [1 | -1, 1 | -1]): SketchTarget | null {
  if (!payload) return null;
  if (payload.round) return { type: 'round', round: payload.round, radial: payload.radial ?? 'radius' };
  if (payload.edge && payload.edge2) {
    const s = signs ?? payload.signs;
    return s ? { type: 'angle', a: payload.edge, b: payload.edge2, signs: s } : null;
  }
  if (payload.edge) return { type: 'edge', edge: payload.edge, orient: payload.orient };
  return null;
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

/** False when a horizontal or vertical dimension would measure 0 on this edge (e.g. Vertical on a flat edge). */
function orientFits(edge: SketchEdge, orient: SketchDimOrientation): boolean {
  const length = Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y);
  return orient === 'aligned' || measureSketchEdge(edge, orient) > length * 1e-6;
}

/** PLACE for an edge, with the log that explains a direction falling back to Aligned (never a silent no-op). */
function placeEdge(edge: SketchEdge, requested: SketchDimOrientation, only?: string[]): CommandActionResult {
  const nextState = placeState(edge, requested, only);
  return orientFits(edge, requested)
    ? { nextState }
    : { nextState, logs: [paramMsg('sdOrientZero', { orient: orientName(nextState.sketchDim?.orient ?? 'aligned') })] };
}

function placeState(edge: SketchEdge, requested: SketchDimOrientation, only?: string[]): ActiveCommandState {
  // A direction that would measure 0 on this edge falls back to Aligned, so the box never proposes a length the
  // tool then refuses (placeEdge logs why).
  const orient = orientFits(edge, requested) ? requested : 'aligned';
  return {
    name: SKETCHDIM,
    step: 1,
    mode: 'PLACE',
    prompt: paramMsg('sdPlace', { orient: orientName(orient) }),
    options: [...orientOptions(), { label: paramMsg('sdBoxAngle'), keyword: 'ANGLE' }],
    points: [],
    entityIds: [edge.entityId],
    sketchDim: { orient, edge, ...(only?.length ? { only } : {}) },
  };
}

function roundPlaceState(round: SketchRound, radial: SketchRadialKind, only?: string[]): ActiveCommandState {
  return {
    name: SKETCHDIM,
    step: 1,
    mode: 'PLACE',
    prompt: paramMsg(radial === 'diameter' ? 'sdPlaceDiameter' : 'sdPlaceRadius'),
    options: radialOptions(),
    points: [],
    entityIds: [round.entityId],
    sketchDim: { orient: 'aligned', round, radial, ...(only?.length ? { only } : {}) },
  };
}

function anglePlaceState(a: SketchEdge, b: SketchEdge, only?: string[]): ActiveCommandState {
  return {
    name: SKETCHDIM,
    step: 1,
    mode: 'PLACE',
    prompt: paramMsg('sdPlaceAngle'),
    options: [],
    points: [],
    entityIds: [...new Set([a.entityId, b.entityId])],
    sketchDim: { orient: 'aligned', edge: a, edge2: b, ...(only?.length ? { only } : {}) },
  };
}

function valuePromptKey(t: SketchTarget): string {
  if (t.type === 'round') return t.radial === 'diameter' ? 'sdValueDiameter' : 'sdValueRadius';
  return t.type === 'angle' ? 'sdValueAngle' : 'sdValue';
}

function valueState(doc: CadDocument, payload: SketchDimPayload, place: Point2D): ActiveCommandState | null {
  const target = sketchDimTarget(payload);
  const live = target ? refreshSketchTarget(doc, target) ?? target : null;
  if (!live) return null;
  const measured = measureSketchTarget(live);
  const prec = doc.settings.precision;
  const next: SketchDimPayload = { ...payload, place, measured, error: null, blockers: undefined };
  if (live.type === 'edge') next.edge = live.edge;
  else if (live.type === 'round') next.round = live.round;
  else {
    next.edge = live.a;
    next.edge2 = live.b;
  }
  return {
    name: SKETCHDIM,
    step: 2,
    mode: 'VALUE',
    prompt: paramMsg(valuePromptKey(live), { val: measured.toFixed(prec) }),
    options: [{ label: paramMsg('sdChipDriven'), keyword: 'DRIVEN' }],
    points: [],
    entityIds: live.type === 'angle' ? [...new Set([live.a.entityId, live.b.entityId])] : [live.type === 'edge' ? live.edge.entityId : live.round.entityId],
    numbers: [measured],
    sketchDim: next,
  };
}

function sketchable(e: CadEntity): boolean {
  return e.type === 'line' || (e.type === 'polyline' && e.vertices.length >= 2);
}

function defaultRadial(round: SketchRound): SketchRadialKind {
  return round.full ? 'diameter' : 'radius';
}

/** Start SKETCHDIM: verb-first (pick an object) or noun-first on one selected line / circle / arc / polyline. */
export function tryStartSketchDim(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  if (cmd !== SKETCHDIM) return null;
  if (doc.activeTraceId) return { nextState: null, logs: [paramMsg('traceBlocked', { cmd })] };
  if (doc.activeSpace !== 'model') return { nextState: null, logs: [paramMsg('pickNeedsModel')] };
  const selected = doc.entities.filter((e) => selectedIds.has(e.id) && isEntityVisible(e, doc) && !isEntityLocked(e, doc));
  if (selected.length === 1) {
    const e = selected[0];
    if (e.type === 'line') {
      const edge = sketchEdgeOf(e);
      if (edge && edge !== 'arcSegment' && Math.hypot(edge.q.x - edge.p.x, edge.q.y - edge.p.y) > 0) {
        return { nextState: placeState(edge, 'aligned'), selection: new Set() };
      }
    }
    if (e.type === 'circle' || e.type === 'arc') {
      const round = sketchRoundOf(e);
      if (round && round.radius > 0) return { nextState: roundPlaceState(round, defaultRadial(round)), selection: new Set() };
    }
    if (sketchable(e) && e.type === 'polyline') return { nextState: pickState([e.id]) };
  }
  if (selected.length === 2 && selected.every((e) => e.type === 'line')) {
    const [a, b] = selected.map((e) => sketchEdgeOf(e));
    if (a && b && a !== 'arcSegment' && b !== 'arcSegment' && sketchEdgesMakeAngle(a, b)) {
      return { nextState: anglePlaceState(a, b), selection: new Set() };
    }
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

const sameEdge = (a: SketchEdge, b: SketchEdge) => a.entityId === b.entityId && a.i === b.i && a.j === b.j;

// Only explicit Angle mode looks for a second edge. PLACE always commits the visible ghost, even at a snap.
function secondEdgeAt(doc: CadDocument, first: SketchEdge, pt: Point2D, pickTol: number, only?: string[]) {
  const picked = pickSketchEdge(doc, pt, pickTol, only?.length ? new Set(only) : undefined);
  if (!picked.edge) return { error: picked.reason === 'locked' ? pickFailure('locked') : paramMsg('dcSecond', { cmd: SKETCHDIM, label: paramMsg('sdBoxAngle') }) };
  if (sameEdge(picked.edge, first) || !sketchEdgesMakeAngle(first, picked.edge)) {
    return { error: paramMsg('sdParallel') };
  }
  return { edge: picked.edge };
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
    const picked = pickSketchTarget(doc, pt, pickTol, only);
    if (picked.round) return { nextState: roundPlaceState(picked.round, defaultRadial(picked.round), payload.only) };
    if (!picked.edge) return { nextState: state, logs: [pickFailure(picked.reason)] };
    return placeEdge(picked.edge, payload.orient, payload.only);
  }
  if (state.step === 1) {
    if (state.mode === 'PICK_ANGLE' && payload.edge) {
      const second = secondEdgeAt(doc, payload.edge, pt, pickTol, payload.only);
      return second.edge
        ? { nextState: anglePlaceState(payload.edge, second.edge, payload.only) }
        : { nextState: state, logs: [second.error] };
    }
    if (payload.edge && payload.edge2) {
      const signs = sketchAngleSigns(payload.edge, payload.edge2, pt);
      if (!signs) return { nextState: pickState(payload.only), logs: [paramMsg('sdFailed', { msg: paramMsg('sdParallel') })] };
      const next = valueState(doc, { ...payload, signs }, pt);
      return next ? { nextState: next } : { nextState: pickState(payload.only), logs: [paramMsg('sdFailed', { msg: paramMsg('sdEdgeGone') })] };
    }
    if (payload.edge || payload.round) {
      const next = valueState(doc, payload, pt);
      if (!next) return { nextState: pickState(payload.only), logs: [paramMsg('sdFailed', { msg: paramMsg('sdEdgeGone') })] };
      return { nextState: next };
    }
  }
  return { nextState: state, logs: [paramMsg('sdValueWait')] };
}

/** What the log calls the applied value ("Length", "Radius", "Angle"…). */
function appliedName(t: SketchTarget): string {
  return constraintKindName(sketchTargetKind(t));
}

/** Apply the value step (typed value, Enter = measured value, or DRIVEN). */
function applyValue(state: ActiveCommandState, raw: string, doc: CadDocument, asDriven: boolean): CommandActionResult {
  const payload = state.sketchDim;
  const target = sketchDimTarget(payload);
  if (!payload || !target || !payload.place) return { nextState: pickState() };
  const place = payload.place;
  const measured = payload.measured ?? measureSketchTarget(target);
  const trimmedRaw = raw.trim();
  let normalizedRaw = trimmedRaw;
  if (isTypedCommaModeActive() && trimmedRaw.includes(',') && /^[@#]?[-+\d.,\s]+$/.test(trimmedRaw)) {
    const parsedVal = parseCommandNumber(trimmedRaw, sketchTargetKind(target) === 'angle');
    if (parsedVal === null) {
      return { nextState: state, logs: [paramMsg('sdFailed', { msg: paramMsg('dcBadOrConflict') })] };
    }
    normalizedRaw = String(parsedVal);
  }
  const expression = normalizedRaw === '' ? exactValueText(measured) : normalizedRaw;
  const ids = { dimId: createId(), constraintId: createId('con') };
  const lang = paramLang();
  const trial = applySketchTarget(doc, target, place, expression, { ...ids, asDriven, lang });
  if (trial.status === 'failed') {
    const message = trial.message ?? paramMsg('dcBadOrConflict');
    return {
      nextState: { ...state, sketchDim: { ...payload, error: message, blockers: trial.removableIds?.length ? trial.removableIds : undefined } },
      logs: [paramMsg('sdFailed', { msg: message })],
    };
  }
  const shownValue = trial.value ?? Number(expression);
  const shown = /^[-+]?[\d.,]+$/.test(expression) && Number.isFinite(shownValue)
    ? String(Number(shownValue.toFixed(Math.max(0, Math.min(8, doc.settings.precision)))))
    : expression;
  return {
    // Every new dimension starts Aligned again; a chosen direction applies only to the dimension it was chosen for.
    nextState: pickState(payload.only),
    docPatch: (d) => {
      const res = applySketchTarget(d, target, place, expression, { ...ids, asDriven, lang });
      return res.status === 'failed' ? d : res.doc;
    },
    preSolved: true,
    pushUndo: true,
    undoLabel: SKETCHDIM,
    selection: new Set(),
    logs: [
      trial.status === 'driven'
        ? paramMsg('sdDrivenApplied', { msg: trial.message ?? paramMsg('sdAddedDriven') })
        : paramMsg('sdApplied', { what: appliedName(target), v: shown }),
      // Keeping the corners together changed edges the user did not dimension: say so (Ctrl+Z undoes it).
      ...(trial.status === 'driving' && trial.message ? [trial.message] : []),
      // Like the other dimension commands: say when the dimension goes on the drawing's dimension layer.
      ...dimLayerNote(doc, SKETCHDIM, annotationLayerFor(doc, 'dim')),
    ],
    ...((o) => (o ? { outcome: o } : {}))(dimLayerOutcome(doc, SKETCHDIM, annotationLayerFor(doc, 'dim'))),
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
    if (kw === '' || kw === 'REPICK') return kw === '' ? { nextState: null, logs: [paramMsg('cmdFinished', { cmd: SKETCHDIM })] } : { nextState: state };
    const orient = ORIENT_KEYWORDS[kw];
    if (orient) return { nextState: { ...state, sketchDim: { ...payload, orient } } };
    return { nextState: state, logs: [paramMsg('sdNoEdge')] };
  }
  // Esc in the value box (or a second Esc-like REPICK anywhere after PICK) goes back to picking an object.
  if (kw === 'REPICK') return { nextState: pickState(payload.only), logs: [paramMsg('sdRepick')] };
  if (state.step === 1) {
    if (payload.round) {
      const radial = RADIAL_KEYWORDS[kw];
      if (radial) return { nextState: roundPlaceState(payload.round, radial, payload.only) };
      if (kw === '' || kw === 'BACK') return { nextState: pickState(payload.only) };
      return { nextState: state, logs: [paramMsg(payload.radial === 'diameter' ? 'sdPlaceDiameter' : 'sdPlaceRadius')] };
    }
    if (payload.edge2) {
      if (kw === '' || kw === 'BACK') return { nextState: pickState(payload.only) };
      return { nextState: state, logs: [paramMsg('sdPlaceAngle')] };
    }
    if ((kw === 'ANGLE' || kw === 'VINKEL') && payload.edge) {
      return { nextState: {
        ...state, mode: 'PICK_ANGLE',
        prompt: paramMsg('dcSecond', { cmd: SKETCHDIM, label: paramMsg('sdBoxAngle') }),
        options: orientOptions(),
      } };
    }
    const orient = ORIENT_KEYWORDS[kw];
    if (orient && payload.edge) return placeEdge(payload.edge, orient, payload.only);
    if (kw === '' || kw === 'BACK') return { nextState: pickState(payload.only, payload.orient) };
    return { nextState: state, logs: [state.prompt] };
  }
  if (kw === 'BACK') {
    if (payload.round) return { nextState: roundPlaceState(payload.round, payload.radial ?? 'radius', payload.only) };
    if (payload.edge && payload.edge2) return { nextState: anglePlaceState(payload.edge, payload.edge2, payload.only) };
    if (payload.edge) return { nextState: placeState(payload.edge, payload.orient, payload.only) };
  }
  return applyValue(state, raw, doc, kw === 'DRIVEN');
}

/** The ghost dimension of the PLACE (at the cursor) and VALUE (at the placed point) steps. */
function ghostDimension(state: ActiveCommandState, doc: CadDocument, at: Point2D | null): CadEntity | null {
  const payload = state.sketchDim;
  if (!payload) return null;
  const place = state.step === 2 ? payload.place : at;
  if (!place) return null;
  let target: SketchTarget | null;
  if (payload.edge && payload.edge2 && state.step !== 2) {
    const signs = sketchAngleSigns(payload.edge, payload.edge2, place);
    target = signs ? sketchDimTarget(payload, signs) : null;
  } else target = sketchDimTarget(payload);
  const live = target ? refreshSketchTarget(doc, target) : null;
  return live ? buildSketchTargetDimension(doc, live, place, 'sketchdim-ghost') : null;
}

export function tryComputeSketchDimPreview(
  state: ActiveCommandState,
  cursor: Point2D | null,
  doc: CadDocument,
  viewZoom?: number,
): CommandPreview | null {
  if (state.name !== SKETCHDIM) return null;
  const preview: CommandPreview = { entities: [], rubberBands: [] };
  const zoom = viewZoom && viewZoom > 0 ? viewZoom : doc.camera.zoom;
  const pickTol = 8 / Math.max(zoom, 1e-12);
  const payload = state.sketchDim;
  if (state.step === 0) {
    if (!cursor) return preview;
    const only = payload?.only?.length ? new Set(payload.only) : undefined;
    const picked = pickSketchTarget(doc, cursor, pickTol, only);
    if (picked.edge) preview.rubberBands.push({ p1: picked.edge.p, p2: picked.edge.q, color: HOVER_COLOR });
    if (picked.round) {
      for (const b of sketchRoundBands(doc, picked.round, HOVER_COLOR)) preview.rubberBands.push(b);
    }
    return preview;
  }
  if (state.mode === 'PICK_ANGLE' && payload?.edge) {
    const second = cursor && secondEdgeAt(doc, payload.edge, cursor, pickTol, payload.only);
    if (second?.edge) preview.rubberBands.push({ p1: second.edge.p, p2: second.edge.q, color: SECOND_EDGE_COLOR });
  } else {
    const ghost = ghostDimension(state, doc, cursor);
    if (ghost) preview.entities.push(ghost);
  }
  if (payload?.edge) preview.rubberBands.push({ p1: payload.edge.p, p2: payload.edge.q, color: HOVER_COLOR });
  if (payload?.edge2) preview.rubberBands.push({ p1: payload.edge2.p, p2: payload.edge2.q, color: HOVER_COLOR });
  if (payload?.round) {
    const round = refreshSketchRound(doc, payload.round) ?? payload.round;
    for (const b of sketchRoundBands(doc, round, HOVER_COLOR)) preview.rubberBands.push(b);
  }
  if (state.step === 2 && payload?.blockers?.length) {
    for (const b of sketchConflictBands(doc, payload.blockers)) preview.rubberBands.push(b);
  }
  return preview;
}

/** World point of the value box in the VALUE step (the middle of the placed dimension text), or null. */
export function sketchDimValueAnchor(state: ActiveCommandState | null, doc: CadDocument): Point2D | null {
  if (!state || state.name !== SKETCHDIM || state.step !== 2) return null;
  const ghost = ghostDimension(state, doc, null);
  return ghost && ghost.type === 'dimension' ? sketchDimensionTextPoint(ghost) : null;
}

/** What the VALUE step's box shows: its anchor, the point it opens away from and its label key. */
export function sketchDimValueBoxInfo(
  state: ActiveCommandState | null,
  doc: CadDocument,
): { anchor: Point2D; away: Point2D; labelKey: string; key: string } | null {
  const anchor = sketchDimValueAnchor(state, doc);
  const target = sketchDimTarget(state?.sketchDim);
  if (!anchor || !target || !state?.sketchDim) return null;
  const live = refreshSketchTarget(doc, target) ?? target;
  const sd = state.sketchDim;
  const id = target.type === 'round' ? target.round.entityId : target.type === 'angle' ? `${target.a.entityId}:${target.b.entityId}` : target.edge.entityId;
  return {
    anchor,
    away: sketchTargetAwayPoint(live),
    labelKey: sketchDimBoxLabelKey(live),
    key: `place:${target.type}:${id}:${sd.place?.x}:${sd.place?.y}:${sd.orient}:${sd.radial ?? ''}`,
  };
}

/** Label of the value box for a target: Length / Horizontal / Vertical / Radius / Diameter / Angle. */
export function sketchDimBoxLabelKey(t: SketchTarget): string {
  if (t.type === 'round') return t.radial === 'diameter' ? 'sdBoxDiameter' : 'sdBoxRadius';
  if (t.type === 'angle') return 'sdBoxAngle';
  return t.orient === 'horizontal' ? 'sdChipHorizontal' : t.orient === 'vertical' ? 'sdChipVertical' : 'sdBoxLength';
}
