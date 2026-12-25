/**
 * Canvas-first placement for annotation objects (AGENTS.md §7.2).
 *
 * Dialogs such as TABLE, FIELD, TOLERANCE (GD&T) and DATALINK build their entities and hand them to
 * `PLACEENTITIES`. The user then places them on the canvas with a live ghost preview and full OSNAP
 * (the canvas snaps the cursor before it reaches the command), or types x,y. Esc / Enter cancels
 * without touching the drawing. QDIM uses the same idea for its dimension line position.
 */
import { dist, isBBoxValid, Point2D } from '@geom/index';
import {
  alignMultileaders,
  ArcTextEntity,
  arctextGlyphs,
  CadDocument,
  CadEntity,
  createArcTextEntity,
  createQuickDimensions,
  ucsAxes,
  entityDistanceToPoint,
  isEntityVisible,
  setDimensionInspection,
  DimensionEntity,
  entityBBox,
  cloneEntity,
  LeaderEntity,
  makeBaseProps,
  parseCadInput,
  rotateEntity,
  translateEntity,
} from '@core/index';
import { bindDimensionAssociations } from '@parametric/index';
import { historyLine, historyLineCount, historyPart, type HistoryValue } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const PLACE_ENTITIES_CMD = 'PLACEENTITIES';

/** Request from a dialog to place prepared entities on the canvas. */
export interface PlaceEntitiesRequest {
  /** Command name shown in prompts and logs (e.g. "TABLE", "FIELD", "TOLERANCE", "DATALINK"). */
  label: string;
  /** Entities built at `anchor`; they are moved so `anchor` lands on the picked point. */
  entities: CadEntity[];
  /** Reference point that follows the cursor (e.g. the table's top-left corner). */
  anchor: Point2D;
  /** Offer a leader: first click = arrow tip on the feature, second click = where the object goes. */
  allowLeader?: boolean;
  /** What the user is placing, for the prompt ("table", "field text", "GD&T frame"). */
  noun?: string;
  /** Start in leader mode (requires `allowLeader`). */
  startWithLeader?: boolean;
  /**
   * Dialog to return to when placement is cancelled (Esc / Cancel / Back), so typed values are not lost.
   * `draftKey` names the stashed dialog values (see components/dialogDrafts.ts); it is cleared once placed.
   */
  returnTo?: { dialog: string; tab?: string; draftKey?: string };
  /**
   * Geometry stamps (AGENTS.md §7.2): keep placing copies until Enter / Esc / Done, one Undo per copy, and offer
   * R = rotate 90°. The first Esc before anything is placed still returns to the dialog. No scale option on purpose:
   * the callers (e.g. FINGERBOX) build parts whose size is fixed by material and kerf.
   */
  stamp?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Layers: put annotation where the drawing already keeps it (RAPPORT §4: lag 0 → målelag)
// ---------------------------------------------------------------------------------------------

/** Hidden layer that keeps the editable source text after STROKEFONT (see annotateDataFlows.ts). */
const STROKEFONT_SOURCE_LAYER_NAME = 'STROKEFONT-SOURCE';

const DIM_LAYER_NAMES = ['DIMENSIONS', 'DIMENSION', 'DIMS', 'DIM', 'MAAL', 'MÅL', 'MAALSAETNING', 'MÅLSÆTNING', 'ANNO', 'ANNOTATION'];
const TEXT_LAYER_NAMES = ['TEXT', 'TEKST', 'TXT', 'NOTES', 'NOTER', 'ANNO', 'ANNOTATION'];

/**
 * Pick the layer an annotation should go on: the layer most existing objects of the same kind use,
 * else a conventionally named layer, else the current layer.
 */
export function annotationLayerFor(doc: CadDocument, kind: 'dim' | 'text'): string {
  // Never auto-pick a layer the new object would be invisible or uneditable on (e.g. the hidden
  // STROKEFONT-SOURCE copy layer, which can become the most used text layer).
  const layerOk = (name: string) => {
    const l = doc.layers.find((x) => x.name === name);
    return Boolean(l) && !l!.locked && !l!.frozen && l!.visible !== false && name !== STROKEFONT_SOURCE_LAYER_NAME;
  };
  const types = kind === 'dim' ? new Set(['dimension', 'tolerance']) : new Set(['text', 'mtext', 'table']);
  const counts = new Map<string, number>();
  for (const e of doc.entities) {
    if (types.has(e.type) && e.layer !== '0') counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
  }
  const best = [...counts.entries()].filter(([name]) => layerOk(name)).sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  const names = kind === 'dim' ? DIM_LAYER_NAMES : TEXT_LAYER_NAMES;
  for (const n of names) {
    const hit = doc.layers.find((l) => l.name.toUpperCase() === n);
    if (hit && layerOk(hit.name)) return hit.name;
  }
  if (doc.currentLayer && layerOk(doc.currentLayer)) return doc.currentLayer;
  if (layerOk('0')) return '0';
  // Last resort: any visible, editable layer, so the placed object never disappears on placement.
  return doc.layers.find((l) => layerOk(l.name))?.name ?? '0';
}

/**
 * Layer for a new table (TABLE, DATALINK, WORKSHEET): the current layer, like drawn geometry, so a table lands
 * where the user is working. Only when the current layer is 0 or cannot take the table (hidden, frozen, locked)
 * does it go where the drawing keeps its text (annotationLayerFor).
 */
export function tableLayerFor(doc: CadDocument): string {
  const cur = doc.layers.find((l) => l.name === doc.currentLayer);
  if (cur && cur.name !== '0' && !cur.locked && !cur.frozen && cur.visible !== false) return cur.name;
  return annotationLayerFor(doc, 'text');
}

/**
 * Message when new annotation would land on a hidden, frozen or locked layer (only possible when no usable layer
 * is left: annotationLayerFor falls back to '0'). Callers refuse the commit instead of saving an invisible object.
 */
export function unusableLayerMessage(doc: CadDocument, layers: Array<string | undefined>, label: string): string | null {
  for (const name of layers) {
    const l = doc.layers.find((x) => x.name === name);
    if (l && (l.visible === false || l.frozen || l.locked)) {
      return `${label}: Not placed — layer "${l.name}" is hidden, frozen or locked. Show or unlock a layer (Layers panel), then try again.`;
    }
  }
  return null;
}

/** Why canvas placement cannot start now (dialogs show it and stay open), or null when it can. */
export function placementBlockedReason(doc: CadDocument): string | null {
  if (doc.activeTraceId) return 'Exit Trace first — the drawing is protected while a TRACE overlay is active.';
  if (doc.activeSpace !== 'model') {
    return 'Placing needs the Model tab: close this dialog, click the Model tab, then open it again — your values are kept.';
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// PLACEENTITIES
// ---------------------------------------------------------------------------------------------

/** Prompts of stamping placement; the text after "LABEL: " is a UI catalog key (13 languages). */
export const STAMP_PROMPT_FIRST = 'Click to place (OSNAP on), or type x,y · R rotates 90° · Esc goes back to the dialog:';
export const STAMP_PROMPT_NEXT = 'Click to place another copy, or type x,y · R rotates 90° · Enter or Esc ends:';

function stampPrompt(label: string, placed: number): string {
  return `${label}: ${placed > 0 ? STAMP_PROMPT_NEXT : STAMP_PROMPT_FIRST}`;
}

function placementPrompt(label: string, noun: string, leaderMode: boolean, step: number): string {
  if (leaderMode && step === 0) return `${label}: Click the edge for the arrow tip, or type x,y:`;
  if (leaderMode) return `${label}: Click where the ${noun} goes (Esc cancels):`;
  return `${label}: Click to place the ${noun} (OSNAP on), or type x,y. Esc cancels:`;
}

export function createPlaceEntitiesCommandState(req: PlaceEntitiesRequest): ActiveCommandState {
  const noun = req.noun ?? 'object';
  const leader = Boolean(req.allowLeader && req.startWithLeader);
  return {
    name: PLACE_ENTITIES_CMD,
    step: 0,
    mode: leader ? 'LEADER' : 'PLACE',
    pendingText: req.label,
    pendingEntities: req.entities,
    placeAnchor: { ...req.anchor },
    numbers: [],
    points: [],
    prompt: req.stamp ? stampPrompt(req.label, 0) : placementPrompt(req.label, noun, leader, 0),
    options: req.stamp ? stampOptions(0, Boolean(req.returnTo)) : placeOptions(Boolean(req.allowLeader), leader, Boolean(req.returnTo)),
    placeNoun: noun,
    ...(req.returnTo ? { placeReturn: { ...req.returnTo } } : {}),
    ...(req.stamp ? { placeStamp: { rotation: 0, placed: 0 } } : {}),
  };
}

function stampOptions(placed: number, canGoBack: boolean): NonNullable<ActiveCommandState['options']> {
  return [
    { label: 'Rotate 90°', keyword: 'R' },
    ...(placed > 0 ? [{ label: 'Done', keyword: 'DONE' }] : []),
    ...(placed === 0 && canGoBack ? [{ label: '‹ Back to dialog', keyword: 'BACK' }] : []),
    ...(placed === 0 ? [{ label: 'Cancel', keyword: 'CANCEL' }] : []),
  ];
}

function placeOptions(allowLeader: boolean, leaderOn: boolean, canGoBack: boolean): NonNullable<ActiveCommandState['options']> {
  return [
    ...(allowLeader ? [{ label: leaderOn ? 'Without leader' : 'With leader arrow', keyword: 'LEADER' }] : []),
    ...(canGoBack ? [{ label: '‹ Back to dialog', keyword: 'BACK' }] : []),
    { label: 'Cancel', keyword: 'CANCEL' },
  ];
}

/** Leave placement without placing anything; reopen the source dialog (values kept) when there is one. */
export function cancelPlaceEntities(state: ActiveCommandState): CommandActionResult {
  const label = state.pendingText ?? 'PLACE';
  const back = state.placeReturn;
  if (!back) return { nextState: null, logs: [historyLine('{label}: Cancelled — nothing was placed.', { label })] };
  return {
    nextState: null,
    openDialog: back.dialog as CommandActionResult['openDialog'],
    ...(back.tab ? { dialogTab: back.tab } : {}),
    logs: [historyLine('{label}: Nothing placed — back in the dialog with your values.', { label })],
  };
}

function nounOf(state: ActiveCommandState): string {
  return state.placeNoun ?? 'object';
}

function boxOf(entities: readonly CadEntity[], doc: CadDocument) {
  let minX = Infinity, minY = Infinity;
  for (const e of entities) {
    const b = entityBBox(e, doc);
    if (!isBBoxValid(b)) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
  }
  return Number.isFinite(minX) ? { x: minX, y: minY } : null;
}

/** Offset that keeps the turned layout's lower-left corner where the unturned one had it, so the parts stay on the
 *  same side of the cursor (computed once per R press, not per mouse move). */
function rotationShift(state: ActiveCommandState, rotation: number, doc: CadDocument): Point2D {
  const ents = state.pendingEntities ?? [];
  if (!rotation || !ents.length) return { x: 0, y: 0 };
  const anchor = state.placeAnchor ?? { x: 0, y: 0 };
  const angle = (rotation * Math.PI) / 180;
  const before = boxOf(ents, doc);
  const after = boxOf(ents.map((e) => rotateEntity(e, anchor, angle)), doc);
  return before && after ? { x: before.x - after.x, y: before.y - after.y } : { x: 0, y: 0 };
}

/** Entities moved (and, while stamping, rotated about the anchor) to `target`. `freshIds` gives every copy after
 *  the first new ids at commit time only (the ghost reuses the prepared ids, so mouse moves allocate no ids). */
/** The placed thing in the history line, in the UI language for the nouns the dialogs use. */
function nounText(state: ActiveCommandState): HistoryValue {
  const noun = nounOf(state);
  const table = /^(linked table|table) \((\d+)×(\d+)\)$/.exec(noun);
  if (table) {
    const vars = { rows: table[2], cols: table[3] };
    return table[1] === 'linked table' ? historyPart('linked table ({rows}×{cols})', vars) : historyPart('table ({rows}×{cols})', vars);
  }
  const field = /^field "(.*)"$/s.exec(noun);
  if (field) return historyPart('field "{field}"', { field: field[1] });
  if (noun === 'GD&T frame') return historyPart('GD&T frame');
  if (noun === 'object') return historyPart('object');
  return noun;
}

function movedEntities(state: ActiveCommandState, target: Point2D, freshIds = false): CadEntity[] {
  const anchor = state.placeAnchor ?? { x: 0, y: 0 };
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const rot = state.placeStamp?.rotation ?? 0;
  const angle = (rot * Math.PI) / 180;
  const shift = state.placeStamp?.shift ?? { x: 0, y: 0 };
  return (state.pendingEntities ?? []).map((e) => {
    const turned = rot ? rotateEntity(e, anchor, angle) : e;
    const moved = translateEntity(turned, dx + shift.x, dy + shift.y);
    return freshIds ? cloneEntity(moved, true) : moved;
  });
}

/** Leader from the picked feature to the nearest side of the placed object's box. */
function buildLeader(doc: CadDocument, tip: Point2D, placed: readonly CadEntity[], layer: string): LeaderEntity | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of placed) {
    const b = entityBBox(e, doc);
    if (!isBBoxValid(b)) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) return null;
  const midY = (minY + maxY) / 2;
  const attach = Math.abs(tip.x - minX) <= Math.abs(tip.x - maxX) ? { x: minX, y: midY } : { x: maxX, y: midY };
  if (dist(attach, tip) < 1e-6) return null;
  const h = Math.max(1e-3, maxY - minY);
  const landing = { x: attach.x + (attach.x === minX ? -h * 0.6 : h * 0.6), y: midY };
  return {
    ...makeBaseProps(doc),
    layer,
    type: 'leader',
    points: [{ ...tip }, landing, attach],
    text: '',
    textHeight: h * 0.5,
    arrowSize: h * 0.35,
  };
}

export function handlePlaceEntitiesPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult {
  const label = state.pendingText ?? 'PLACE';
  if (doc.activeSpace !== 'model') {
    // Annotation is placed in Model Space; a typed point in a layout must not drop it there unseen.
    const back = cancelPlaceEntities(state);
    return { ...back, logs: [historyLine('{label}: Switch to the Model tab to place this — nothing was placed.', { label }), ...(back.logs ?? []).slice(1)] };
  }
  const leaderMode = state.mode === 'LEADER';
  if (leaderMode && state.step === 0) {
    return {
      nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: placementPrompt(label, nounOf(state), true, 1) },
    };
  }
  const stamp = state.placeStamp;
  const placed = movedEntities(state, worldPt, Boolean(stamp && stamp.placed > 0));
  // Never save an object onto a hidden / frozen / locked layer (e.g. the only layer 0 is hidden).
  const blocked = unusableLayerMessage(doc, placed.map((e) => e.layer), label);
  if (blocked) {
    const back = cancelPlaceEntities(state);
    return { ...back, logs: [blocked, ...(back.logs ?? []).slice(1)] };
  }
  const extra: CadEntity[] = [];
  if (leaderMode && state.points[0]) {
    const layer = placed[0]?.layer ?? doc.currentLayer;
    const leader = buildLeader(doc, state.points[0], placed, layer);
    if (leader) extra.push(leader);
  }
  const all = [...placed, ...extra];
  const prec = doc.settings.precision;
  if (stamp) {
    const placedCount = stamp.placed + 1;
    const { placeReturn: _done, ...rest } = state;
    return {
      // Stay in placement for the next copy. Once something is placed, Esc ends here instead of reopening the dialog.
      nextState: { ...rest, placeStamp: { ...stamp, placed: placedCount }, prompt: stampPrompt(label, placedCount), options: stampOptions(placedCount, false) },
      docPatch: (d) => ({ ...d, entities: [...d.entities, ...all] }),
      pushUndo: true,
      selection: new Set(placed.map((e) => e.id)),
      ...(state.placeReturn?.draftKey ? { clearDialogDraft: state.placeReturn.draftKey } : {}),
      logs: [`${label}: Placed ${nounOf(state)} at (${worldPt.x.toFixed(prec)}, ${worldPt.y.toFixed(prec)})${stamp.rotation ? `, rotated ${stamp.rotation}°` : ''}.`],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, ...all] }),
    pushUndo: true,
    selection: new Set(placed.map((e) => e.id)),
    ...(state.placeReturn?.draftKey ? { clearDialogDraft: state.placeReturn.draftKey } : {}),
    logs: [historyLine('{label}: Placed {noun} at ({x}, {y}){leader}.', {
      label, noun: nounText(state), x: worldPt.x.toFixed(prec), y: worldPt.y.toFixed(prec), leader: extra.length ? historyPart(' with leader arrow') : '',
    })],
  };
}

export function handlePlaceEntitiesInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
): CommandActionResult {
  const label = state.pendingText ?? 'PLACE';
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const stamp = state.placeStamp;
  if (stamp) {
    if (upper === 'R' || upper === 'R90' || upper === 'ROTATE' || upper === 'R-90') {
      const rotation = (stamp.rotation + (upper === 'R-90' ? 270 : 90)) % 360;
      return { nextState: { ...state, placeStamp: { ...stamp, rotation, shift: rotationShift(state, rotation, doc) } }, logs: [`${label}: Rotation ${rotation}°.`] };
    }
    if (stamp.placed > 0 && (!trimmed || upper === 'DONE' || upper === 'CANCEL')) {
      return { nextState: null, logs: [`${label}: Done — copies placed: ${stamp.placed}.`] };
    }
  }
  if (upper === 'BACK') return cancelPlaceEntities(state);
  if (!trimmed || upper === 'CANCEL') {
    // Cancel = give up: close and forget the dialog values (Back / Esc keep them).
    return {
      nextState: null,
      ...(state.placeReturn?.draftKey ? { clearDialogDraft: state.placeReturn.draftKey } : {}),
      logs: [historyLine('{label}: Cancelled — nothing was placed.', { label })],
    };
  }
  if (upper === 'LEADER' || upper === 'L') {
    const on = state.mode !== 'LEADER';
    return {
      nextState: {
        ...state,
        mode: on ? 'LEADER' : 'PLACE',
        step: 0,
        points: [],
        basePoint: null,
        prompt: placementPrompt(label, nounOf(state), on, 0),
        options: placeOptions(true, on, Boolean(state.placeReturn)),
      },
      logs: [on ? historyLine('{label}: Leader on — click the feature first, then where the {noun} goes.', { label, noun: nounText(state) })
        : historyLine('{label}: Leader off.', { label })],
    };
  }
  const parsed = parseCadInput(trimmed, state.basePoint ?? null, cursorWorld, doc.ucs);
  if (parsed.kind === 'point') return handlePlaceEntitiesPoint(state, parsed.point, doc);
  return { nextState: state, logs: [historyLine('{label}: Click on the canvas or type x,y. Esc cancels.', { label })] };
}

export function computePlaceEntitiesPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview {
  // Leader tip pick: keep the feature under the cursor visible (no frame on top of the OSNAP target).
  if (state.mode === 'LEADER' && state.step === 0) return { entities: [], rubberBands: [] };
  const ghost = movedEntities(state, cursor);
  const rubberBands: CommandPreview['rubberBands'] = [];
  if (state.mode === 'LEADER' && state.step === 1 && state.points[0]) {
    const leader = buildLeader(doc, state.points[0], ghost, ghost[0]?.layer ?? doc.currentLayer);
    if (leader) ghost.push(leader);
    else rubberBands.push({ p1: state.points[0], p2: cursor, dashed: true });
  }
  return { entities: ghost, rubberBands };
}

// ---------------------------------------------------------------------------------------------
// QDIM: pick objects (verb- or noun-first), then place the dimension line with a ghost
// ---------------------------------------------------------------------------------------------

export function createQdimPlaceState(entityIds: readonly string[], doc: CadDocument): ActiveCommandState {
  const distinct = countDistinctAxisPositions(doc, entityIds);
  return {
    name: 'QDIM',
    step: 1,
    mode: 'AUTO',
    entityIds: [...entityIds],
    points: [],
    prompt: `QDIM (${entityIds.length} objects · ${distinct.x} distinct X / ${distinct.y} distinct Y positions): Click where the dimension line goes [Horizontal/Vertical/Auto]:`,
    options: [
      { label: 'Horizontal', keyword: 'H' },
      { label: 'Vertical', keyword: 'V' },
      { label: 'Auto (by cursor)', keyword: 'A' },
    ],
  };
}

/** True when the objects give at least 2 distinct positions in some direction (something to chain). */
export function qdimHasChain(doc: CadDocument, ids: readonly string[]): boolean {
  const d = countDistinctAxisPositions(doc, ids);
  return d.x > 0 || d.y > 0;
}

function countDistinctAxisPositions(doc: CadDocument, ids: readonly string[]): { x: number; y: number } {
  const probe = (o: 'horizontal' | 'vertical') => createQuickDimensions(doc, ids, 1, o).length + 1;
  const hx = probe('horizontal');
  const vy = probe('vertical');
  return { x: hx > 1 ? hx : 0, y: vy > 1 ? vy : 0 };
}

/** Box around the picked objects, in the UCS (the corners of each world box, turned into the UCS). */
function selectionBox(doc: CadDocument, ids: readonly string[]) {
  const set = new Set(ids);
  const { turned, toLocal } = ucsAxes(doc);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of doc.entities) {
    if (!set.has(e.id)) continue;
    const b = entityBBox(e, doc);
    if (!isBBoxValid(b)) continue;
    const corners = turned
      ? [toLocal({ x: b.minX, y: b.minY }), toLocal({ x: b.maxX, y: b.minY }), toLocal({ x: b.minX, y: b.maxY }), toLocal({ x: b.maxX, y: b.maxY })]
      : [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }];
    for (const c of corners) {
      minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** Orientation from the chip, or (Auto) from where the cursor is relative to the picked objects. */
export function qdimOrientation(state: ActiveCommandState, doc: CadDocument, cursor: Point2D): 'horizontal' | 'vertical' {
  if (state.mode === 'H') return 'horizontal';
  if (state.mode === 'V') return 'vertical';
  // Auto with only one usable direction (e.g. holes on one horizontal line): use it, never an empty chain.
  const axes = countDistinctAxisPositions(doc, state.entityIds ?? []);
  if (axes.x > 0 && axes.y === 0) return 'horizontal';
  if (axes.y > 0 && axes.x === 0) return 'vertical';
  const box = selectionBox(doc, state.entityIds ?? []);
  if (!box) return 'horizontal';
  cursor = ucsAxes(doc).toLocal(cursor);
  const outX = cursor.x < box.minX ? box.minX - cursor.x : cursor.x > box.maxX ? cursor.x - box.maxX : 0;
  const outY = cursor.y < box.minY ? box.minY - cursor.y : cursor.y > box.maxY ? cursor.y - box.maxY : 0;
  return outX > outY ? 'vertical' : 'horizontal';
}

/** Build the chained dimensions with their dimension line through the cursor. */
export function buildQdimAt(state: ActiveCommandState, doc: CadDocument, cursor: Point2D): DimensionEntity[] {
  const ids = state.entityIds ?? [];
  const orientation = qdimOrientation(state, doc, cursor);
  const layer = annotationLayerFor(doc, 'dim');
  const raw = createQuickDimensions(doc, ids, 1, orientation);
  // The dimension line goes through the cursor, measured across the UCS axis the chain runs along.
  const { toLocal, toWorld } = ucsAxes(doc);
  const at = toLocal(cursor);
  return raw.map((dim) => {
    const t = toLocal(dim.textPos);
    return {
      ...dim,
      layer,
      textPos: toWorld(orientation === 'horizontal' ? { x: t.x, y: at.y } : { x: at.x, y: t.y }),
      ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
    };
  });
}

export function handleQdimPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult {
  const dims = buildQdimAt(state, doc, worldPt).map((d) => bindDimensionAssociations(d, doc, 1e-2));
  if (dims.length === 0) {
    return { nextState: state, logs: ['QDIM: The picked objects have fewer than 2 distinct positions in this direction — try [Horizontal/Vertical] or pick more objects.'] };
  }
  const blocked = unusableLayerMessage(doc, [dims[0].layer], 'QDIM');
  if (blocked) return { nextState: state, logs: [blocked] };
  const orientation = qdimOrientation(state, doc, worldPt);
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, ...dims] }),
    pushUndo: true,
    selection: new Set(dims.map((d) => d.id)),
    logs: [orientation === 'horizontal'
      ? historyLineCount(dims.length, 'QDIM: Created 1 chained horizontal dimension on layer "{layer}". Drag the grips to adjust.',
        'QDIM: Created {count} chained horizontal dimensions on layer "{layer}". Drag the grips to adjust.', { layer: dims[0].layer })
      : historyLineCount(dims.length, 'QDIM: Created 1 chained vertical dimension on layer "{layer}". Drag the grips to adjust.',
        'QDIM: Created {count} chained vertical dimensions on layer "{layer}". Drag the grips to adjust.', { layer: dims[0].layer })],
  };
}

export function handleQdimInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult {
  const upper = rawInput.trim().toUpperCase();
  if (upper === 'H' || upper === 'HORIZONTAL' || upper === 'V' || upper === 'VERTICAL' || upper === 'A' || upper === 'AUTO') {
    const mode = upper[0] === 'H' ? 'H' : upper[0] === 'V' ? 'V' : 'AUTO';
    return {
      nextState: { ...state, mode },
      logs: [mode === 'H' ? historyLine('QDIM: Horizontal chain — click where the dimension line goes.')
        : mode === 'V' ? historyLine('QDIM: Vertical chain — click where the dimension line goes.')
          : historyLine('QDIM: Automatic (by cursor side) chain — click where the dimension line goes.')],
    };
  }
  if (!upper || upper === 'CANCEL') return { nextState: null, logs: ['QDIM: Cancelled — nothing was added.'] };
  const parsed = parseCadInput(rawInput.trim(), null, cursorWorld, doc.ucs);
  if (parsed.kind === 'point') return handleQdimPoint(state, parsed.point, doc);
  return { nextState: state, logs: ['QDIM: Click where the dimension line goes, or choose [Horizontal/Vertical/Auto].'] };
}

export function computeQdimPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview {
  return { entities: buildQdimAt(state, doc, cursor), rubberBands: [] };
}

// ---------------------------------------------------------------------------------------------
// Verb-first picking (AGENTS.md §7.1): with nothing selected, ask for objects on the canvas instead of
// stopping with "Select … first". Enter hands the picked set back to the command (see SELECT in
// handleCommandInput → startCommand).
// ---------------------------------------------------------------------------------------------

export function createVerbFirstPickState(name: string, what: string, note?: string, initialIds: readonly string[] = []): CommandActionResult {
  return {
    nextState: {
      name,
      step: -1,
      mode: 'SELECT',
      prompt: `${name}: Select ${what} on the canvas (click, or W/C window), then press Enter:`,
      options: [
        { label: 'Window', keyword: 'W' },
        { label: 'All', keyword: 'ALL' },
        { label: 'Done', keyword: 'DONE' },
      ],
      points: [],
      entityIds: [...initialIds],
    },
    // Keep what is already picked (e.g. 1 of 2 dimensions) so the next click adds to it.
    ...(initialIds.length ? { selection: new Set(initialIds) } : {}),
    logs: note ? [note] : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// DIMINSPECT: ask for label, rate and shape instead of fixed "INSP / 100% / round" (RAPPORT §4)
// ---------------------------------------------------------------------------------------------

type InspectShape = 'round' | 'angular';

function inspectPrompt(n: number, label: string, rate: string, shape: InspectShape): string {
  return `DIMINSPECT (${n} dimension${n === 1 ? '' : 's'}): ${shape} · "${label}" · ${rate} — press Enter to apply, or type label,rate (e.g. KONTROL,25%):`;
}

export function createDimInspectOptionsState(dimIds: readonly string[], label = 'INSP', rate = '100%', shape: InspectShape = 'round'): ActiveCommandState {
  return {
    name: 'DIMINSPECT',
    step: 1,
    mode: shape,
    pendingText: `${label}\u0000${rate}`,
    entityIds: [...dimIds],
    points: [],
    prompt: inspectPrompt(dimIds.length, label, rate, shape),
    options: [
      { label: 'Apply', keyword: 'APPLY' },
      { label: 'Round', keyword: 'ROUND' },
      { label: 'Angular', keyword: 'ANGULAR' },
      { label: '100%', keyword: '100%' },
      { label: '50%', keyword: '50%' },
      { label: '25%', keyword: '25%' },
      { label: 'Remove', keyword: 'REMOVE' },
    ],
  };
}

export function handleDimInspectInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult {
  const ids = state.entityIds ?? [];
  const [label0, rate0] = (state.pendingText ?? 'INSP\u0000100%').split('\u0000');
  let label = label0 || 'INSP';
  let rate = rate0 || '100%';
  let shape = (state.mode as InspectShape) || 'round';
  const raw = rawInput.trim();
  const up = raw.toUpperCase();
  if (up === 'REMOVE') {
    return {
      nextState: null,
      docPatch: (d) => ids.reduce((acc, id) => setDimensionInspection(acc, id, undefined), d),
      pushUndo: true,
      logs: [historyLineCount(ids.length, 'DIMINSPECT: Removed the inspection mark from 1 dimension.', 'DIMINSPECT: Removed the inspection mark from {count} dimensions.')],
    };
  }
  if (!raw || up === 'APPLY') {
    const insp = { shape, label, rate };
    return {
      nextState: null,
      docPatch: (d) => ids.reduce((acc, id) => setDimensionInspection(acc, id, insp), d),
      pushUndo: true,
      selection: new Set(ids),
      logs: [historyLineCount(ids.length, 'DIMINSPECT: Marked 1 dimension for inspection ({shape}, "{label}", {rate}).',
        'DIMINSPECT: Marked {count} dimensions for inspection ({shape}, "{label}", {rate}).', { shape: shape === 'angular' ? historyPart('angular') : historyPart('round'), label, rate })],
    };
  }
  if (up === 'ROUND' || up === 'ANGULAR') shape = up.toLowerCase() as InspectShape;
  else if (/^\d{1,3}\s*%?$/.test(raw)) rate = `${raw.replace(/[\s%]+/g, '')}%`;
  else {
    const parts = raw.split(',').map((p) => p.trim());
    if (parts[0]) label = parts[0].slice(0, 12);
    if (parts[1]) rate = /%$/.test(parts[1]) ? parts[1] : `${parts[1]}%`;
    if (parts[2] && /^(round|angular)$/i.test(parts[2])) shape = parts[2].toLowerCase() as InspectShape;
  }
  void doc;
  return { nextState: createDimInspectOptionsState(ids, label, rate, shape) };
}

// ---------------------------------------------------------------------------------------------
// MLEADERALIGN: click the line to align to (RAPPORT §4: always aligned to the first leader)
// ---------------------------------------------------------------------------------------------

function firstLeaderX(state: ActiveCommandState, doc: CadDocument): number {
  const first = doc.entities.find((e) => e.id === state.entityIds?.[0]);
  return first?.type === 'leader' && first.points.length > 0 ? first.points[first.points.length - 1].x : 0;
}

function alignResult(state: ActiveCommandState, alignX: number, doc: CadDocument): CommandActionResult {
  const ids = state.entityIds ?? [];
  return {
    nextState: null,
    docPatch: (d) => alignMultileaders(d, ids, alignX),
    pushUndo: true,
    selection: new Set(ids),
    logs: [historyLineCount(ids.length, 'MLEADERALIGN: Aligned 1 leader to X={x}.', 'MLEADERALIGN: Aligned {count} leaders to X={x}.', { x: alignX.toFixed(doc.settings.precision) })],
  };
}

export function handleMleaderAlignPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult {
  return alignResult(state, worldPt.x, doc);
}

export function handleMleaderAlignInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult {
  const raw = rawInput.trim();
  if (!raw || raw.toUpperCase() === 'FIRST') return alignResult(state, firstLeaderX(state, doc), doc);
  // A single number is an X value; "12,5" is a Danish decimal comma here (the prompt asks for X only).
  if (/^[-−]?\d*[.,]?\d+$/.test(raw)) return alignResult(state, Number(raw.replace('−', '-').replace(',', '.')), doc);
  const parsed = parseCadInput(raw, null, cursorWorld, doc.ucs);
  if (parsed.kind === 'point') return alignResult(state, parsed.point.x, doc);
  return { nextState: state, logs: ['MLEADERALIGN: Click a point, type an X value, or press Enter for the first leader.'] };
}

export function computeMleaderAlignPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview {
  const aligned = alignMultileaders(doc, state.entityIds ?? [], cursor.x);
  const ids = new Set(state.entityIds ?? []);
  const ghost = aligned.entities.filter((e) => ids.has(e.id));
  let minY = Infinity, maxY = -Infinity;
  for (const e of ghost) {
    if (e.type !== 'leader') continue;
    for (const p of e.points) { minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  }
  const pad = Number.isFinite(minY) ? Math.max(1, (maxY - minY) * 0.1) : 0;
  return {
    entities: ghost,
    rubberBands: Number.isFinite(minY) ? [{ p1: { x: cursor.x, y: minY - pad }, p2: { x: cursor.x, y: maxY + pad }, dashed: true }] : [],
  };
}

// ---------------------------------------------------------------------------------------------
// ARCTEXT: pick arc (verb-first) → type text → choose side / alignment / height with a live ghost
// ---------------------------------------------------------------------------------------------

type ArcAlign = 'center' | 'left' | 'right' | 'fit';

interface ArcTextOpts { align: ArcAlign; side: 'convex' | 'concave'; height: number }

function arcTextOpts(state: ActiveCommandState, doc: CadDocument): ArcTextOpts {
  const [align, side] = (state.mode ?? 'center|convex').split('|');
  return {
    align: (['center', 'left', 'right', 'fit'].includes(align) ? align : 'center') as ArcAlign,
    side: side === 'concave' ? 'concave' : 'convex',
    height: state.numbers?.[0] && state.numbers[0] > 0 ? state.numbers[0] : doc.settings.textHeight || 10,
  };
}

function arcTextOptionsPrompt(o: ArcTextOpts, prec: number): string {
  return `ARCTEXT: ${o.side === 'convex' ? 'Outside' : 'Inside'} · ${o.align} · height ${o.height.toFixed(prec)} — press Enter to place, or choose an option / type a height:`;
}

function buildArcText(state: ActiveCommandState, doc: CadDocument): ArcTextEntity | null {
  const arc = doc.entities.find((e) => e.id === state.entityIds?.[0]);
  if (!arc || arc.type !== 'arc' || !state.pendingText) return null;
  const o = arcTextOpts(state, doc);
  return createArcTextEntity({
    ...makeBaseProps(doc),
    layer: annotationLayerFor(doc, 'text'),
    center: { ...arc.center },
    radius: arc.radius,
    startAngle: arc.startAngle,
    endAngle: arc.endAngle,
    text: state.pendingText,
    height: o.height,
    side: o.side,
    offsetFromArc: o.height * 0.4,
    align: o.align,
  });
}

export function handleArcTextPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult {
  if (state.entityIds && state.entityIds.length > 0) return { nextState: state };
  const hit = doc.entities
    .filter((e) => e.type === 'arc' && isEntityVisible(e, doc))
    .map((e) => ({ e, d: entityDistanceToPoint(e, worldPt, doc) }))
    .sort((a, b) => a.d - b.d)[0];
  if (!hit || hit.d > pickTol * 2.5) return { nextState: state, logs: ['ARCTEXT: Click an arc (circles and lines cannot carry arc text).'] };
  return {
    nextState: { ...state, entityIds: [hit.e.id], prompt: 'ARCTEXT: Type the text to place along the arc, then press Enter:' },
    selection: new Set([hit.e.id]),
    expectText: true,
  };
}

export function handleArcTextInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult {
  const prec = doc.settings.precision;
  if (!state.entityIds || state.entityIds.length === 0) {
    if (!rawInput.trim()) return { nextState: null, logs: ['ARCTEXT: Cancelled.'] };
    return { nextState: state, logs: ['ARCTEXT: Click an arc on the canvas first.'] };
  }
  if (state.step === 0) {
    const text = rawInput.trim();
    if (!text) return { nextState: null, logs: ['ARCTEXT: Cancelled — no text entered.'] };
    const next: ActiveCommandState = {
      ...state,
      step: 1,
      pendingText: text,
      mode: 'center|convex',
      numbers: [doc.settings.textHeight || 10],
      options: [
        { label: 'Place', keyword: 'PLACE' },
        { label: 'Outside / Inside', keyword: 'SIDE' },
        { label: 'Center', keyword: 'CENTER' },
        { label: 'Left', keyword: 'LEFT' },
        { label: 'Right', keyword: 'RIGHT' },
        { label: 'Fit to arc', keyword: 'FIT' },
      ],
      prompt: '',
    };
    return { nextState: { ...next, prompt: arcTextOptionsPrompt(arcTextOpts(next, doc), prec) } };
  }
  const up = rawInput.trim().toUpperCase();
  const o = arcTextOpts(state, doc);
  if (!up || up === 'PLACE') {
    const ent = buildArcText(state, doc);
    if (!ent) return { nextState: null, logs: ['ARCTEXT: The arc no longer exists.'] };
    if (arctextGlyphs(ent).length === 0) {
      return { nextState: state, logs: ['ARCTEXT: The text does not fit on this arc — type a smaller height or choose Outside / Inside.'] };
    }
    const blocked = unusableLayerMessage(doc, [ent.layer], 'ARCTEXT');
    if (blocked) return { nextState: state, logs: [blocked] };
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
      pushUndo: true,
      selection: new Set([ent.id]),
      logs: [o.side === 'convex'
        ? historyLine('ARCTEXT: Placed "{text}" outside the arc ({align}, height {height}).', { text: ent.text, align: o.align, height: o.height.toFixed(prec) })
        : historyLine('ARCTEXT: Placed "{text}" inside the arc ({align}, height {height}).', { text: ent.text, align: o.align, height: o.height.toFixed(prec) })],
    };
  }
  let { align, side, height } = o;
  if (up === 'SIDE' || up === 'INSIDE' || up === 'OUTSIDE') side = up === 'INSIDE' ? 'concave' : up === 'OUTSIDE' ? 'convex' : side === 'convex' ? 'concave' : 'convex';
  else if (up === 'CENTER' || up === 'LEFT' || up === 'RIGHT' || up === 'FIT') align = up.toLowerCase() as ArcAlign;
  else {
    const h = Number(up.replace(',', '.'));
    if (!(Number.isFinite(h) && h > 0)) return { nextState: state, logs: ['ARCTEXT: Choose an option, type a text height, or press Enter to place.'] };
    height = h;
  }
  const next = { ...state, mode: `${align}|${side}`, numbers: [height] };
  return { nextState: { ...next, prompt: arcTextOptionsPrompt({ align, side, height }, prec) } };
}

export function computeArcTextPreview(state: ActiveCommandState, doc: CadDocument): CommandPreview | null {
  if (state.step !== 1) return null;
  const ent = buildArcText(state, doc);
  return ent ? { entities: [ent], rubberBands: [] } : null;
}
