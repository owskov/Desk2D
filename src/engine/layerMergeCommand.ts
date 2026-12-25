/**
 * LAYMRG (Layer Merge, Core): move every object of one or more layers onto another layer and remove those layers.
 *
 * The user always sees which layer disappears and which layer stays before anything changes (laymrg-retning-01: a
 * tester merged the walls into the text layer, because the old command merged the picked layer into the current one
 * without asking, and some languages called the picked layer the "destination").
 *
 * Steps:
 *   1. Layers to merge away: noun-first, the layers of the selected objects; verb-first, click an object on the layer
 *      or type its name. More layers can be added; Enter goes on.
 *   2. Layer that stays: click an object on it, type its name or pick a chip. Enter takes the current layer.
 *   3. Confirmation in plain words, with the objects that move highlighted: Enter or Yes merges, No or Esc cancels.
 * Everything is one Undo step. Layer 0 and DEFPOINTS always stay. A locked layer cannot be merged away; a locked,
 * off or frozen target is allowed and the confirmation says what that means. Objects inside block definitions move too.
 *
 * Lines are written with `historyLine`, so prompts and history are shown in every UI language (cmd.history:: keys).
 * Layer names are compared without regard to letter case and always shown as the layer table spells them.
 */

import type { Point2D } from '@geom/index';
import { isEntityVisible, layerMerge, pickBestEntity, tableNameKey, XREF_LAYER_UNCHANGED_NOTE, xrefHasLayer, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { historyCount, historyJoin, historyLine, historyPart, type HistoryValue } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const LAYMRG = 'LAYMRG';
export const LAYMRG_SOURCE = 'LAYMRG_SOURCE';
export const LAYMRG_TARGET = 'LAYMRG_TARGET';
export const LAYMRG_CONFIRM = 'LAYMRG_CONFIRM';

const MAX_CHIPS = 6;
/** The shared name key of RENAME (tableNames.ts): names that differ only in letter case are one layer. */
const key = tableNameKey;

/** The layer `name` refers to, in any letter case, or undefined. The exact spelling wins. */
function findLayer(doc: CadDocument, name: string): Layer | undefined {
  const k = key(name);
  if (!k) return undefined;
  return doc.layers.find((l) => l.name === name.trim()) ?? doc.layers.find((l) => key(l.name) === k);
}

/** Layers that always stay: 0 and DEFPOINTS. */
function isProtected(name: string): boolean {
  const k = key(name);
  return k === '0' || k === 'DEFPOINTS';
}

/** A list of layer names, each in the quotation marks of the UI language ("Doors", « Doors », „Doors”). */
const layerList = (names: readonly string[]): HistoryValue => historyJoin(names.map((name) => historyPart('"{name}"', { name })));

/** Objects on `layers` in the drawing (model and sheets) and inside block definitions. */
function countOnLayers(doc: CadDocument, layers: readonly string[]): { drawing: number; inBlocks: number; ids: string[] } {
  const keys = new Set(layers.map(key));
  const ids: string[] = [];
  let drawing = 0;
  let inBlocks = 0;
  for (const e of doc.entities) {
    if (!keys.has(key(e.layer))) continue;
    drawing++;
    ids.push(e.id);
  }
  for (const layout of doc.layouts) for (const e of layout.paperEntities ?? []) if (keys.has(key(e.layer))) drawing++;
  for (const trace of doc.traces ?? []) for (const e of trace.entities) if (keys.has(key(e.layer))) drawing++;
  for (const block of Object.values(doc.blocks)) for (const e of block.entities) if (keys.has(key(e.layer))) inBlocks++;
  return { drawing, inBlocks, ids };
}

function objectsPart(doc: CadDocument, layers: readonly string[]): HistoryValue {
  const { drawing, inBlocks } = countOnLayers(doc, layers);
  const main = historyCount(drawing, '1 in the drawing', '{count} in the drawing');
  return inBlocks > 0
    ? historyPart('{drawing}, {blocks}', { drawing: main, blocks: historyCount(inBlocks, '1 inside a block definition', '{count} inside block definitions') })
    : main;
}

/** The objects on the layers being merged away, so the user sees them on the canvas. */
function highlight(doc: CadDocument, sources: readonly string[]): Set<string> {
  return new Set(countOnLayers(doc, sources).ids);
}

function layerChips(doc: CadDocument, exclude: readonly string[], first?: string): ActiveCommandState['options'] {
  const skip = new Set(exclude.map(key));
  const names = doc.layers.map((l) => l.name).filter((n) => !skip.has(key(n)));
  const ordered = first && names.includes(first) ? [first, ...names.filter((n) => n !== first)] : names;
  return ordered.slice(0, MAX_CHIPS).map((n) => ({ label: n, labelDa: n, keyword: n }));
}

function sourceState(doc: CadDocument, sources: string[]): ActiveCommandState {
  return {
    name: LAYMRG,
    step: 0,
    mode: LAYMRG_SOURCE,
    prompt: sources.length === 0
      ? historyLine('LAYMRG: Click an object on the layer to merge away, or type the layer name:')
      : historyLine('LAYMRG: Merging away {layers}. Click an object on another layer to add it, or press Enter to choose the layer that stays:', { layers: layerList(sources) }),
    options: layerChips(doc, [...sources, '0', 'DEFPOINTS']),
    points: [],
    layerMerge: { sources },
  };
}

/** The current layer, when it can be the layer that stays. */
function defaultTarget(doc: CadDocument, sources: readonly string[]): string | undefined {
  const current = findLayer(doc, doc.currentLayer);
  return current && !sources.some((s) => key(s) === key(current.name)) ? current.name : undefined;
}

function targetState(doc: CadDocument, sources: string[]): ActiveCommandState {
  const def = defaultTarget(doc, sources);
  const layers = layerList(sources);
  return {
    name: LAYMRG,
    step: 1,
    mode: LAYMRG_TARGET,
    prompt: def
      ? historyLine('LAYMRG: Merge {layers} into which layer? Click an object on the layer that stays, or type its name <{current}>:', { layers, current: def })
      : historyLine('LAYMRG: Merge {layers} into which layer? Click an object on the layer that stays, or type its name:', { layers }),
    options: layerChips(doc, sources, def),
    points: [],
    layerMerge: { sources },
  };
}

function toTarget(doc: CadDocument, sources: string[], logs: string[] = []): CommandActionResult {
  return { nextState: targetState(doc, sources), selection: highlight(doc, sources), logs, expectText: true };
}

/** Notes about the current, locked and hidden layers, then the question. */
function confirm(doc: CadDocument, sources: string[], target: string): CommandActionResult {
  const targetLayer = findLayer(doc, target)!;
  const notes: string[] = [];
  const current = findLayer(doc, doc.currentLayer);
  if (current && sources.some((s) => key(s) === key(current.name))) {
    notes.push(historyLine('LAYMRG: "{layer}" is the current layer; "{target}" becomes the current layer.', { layer: current.name, target }));
  }
  const targetHidden = !targetLayer.visible || targetLayer.frozen;
  if (targetLayer.locked) notes.push(historyLine('LAYMRG: "{target}" is locked, so the objects that move there are locked too.', { target }));
  if (targetHidden) notes.push(historyLine('LAYMRG: "{target}" is off or frozen, so the objects that move there are hidden too.', { target }));
  for (const s of sources) {
    const layer = findLayer(doc, s);
    if (!targetHidden && layer && (!layer.visible || layer.frozen)) {
      notes.push(historyLine('LAYMRG: "{layer}" is off or frozen; its objects become visible on "{target}".', { layer: layer.name, target }));
    }
    if (xrefHasLayer(doc, s)) {
      notes.push(historyLine(XREF_LAYER_UNCHANGED_NOTE, { cmd: 'LAYMRG', layer: layer?.name ?? s }));
    }
  }
  const objects = objectsPart(doc, sources);
  const prompt = sources.length === 1
    ? historyLine('LAYMRG: Layer "{layer}" disappears and "{target}" stays. Objects that move: {objects}. Merge? [Yes/No] <Yes>:', { layer: sources[0], objects, target })
    : historyLine('LAYMRG: Layers {layers} disappear and "{target}" stays. Objects that move: {objects}. Merge? [Yes/No] <Yes>:', { layers: layerList(sources), objects, target });
  return {
    nextState: {
      name: LAYMRG,
      step: 2,
      mode: LAYMRG_CONFIRM,
      prompt,
      options: [{ label: 'Yes', labelDa: 'Ja', keyword: 'Y' }, { label: 'No', labelDa: 'Nej', keyword: 'N' }],
      points: [],
      layerMerge: { sources, target },
    },
    selection: highlight(doc, sources),
    logs: notes,
  };
}

/** Why `layer` cannot be merged away, or null when it can. */
function sourceRefusal(layer: Layer, sources: readonly string[]): string | null {
  if (isProtected(layer.name)) {
    return historyLine('LAYMRG: Layer "{layer}" always stays and cannot be merged away. Choose another layer; "{layer}" can be the layer that stays.', { layer: layer.name });
  }
  if (layer.locked) {
    return historyLine('LAYMRG: Layer "{layer}" is locked. Unlock it first (padlock in the layer list, or LAYULK), then merge it away.', { layer: layer.name });
  }
  if (sources.some((s) => key(s) === key(layer.name))) {
    return historyLine('LAYMRG: Layer "{layer}" is already in the list.', { layer: layer.name });
  }
  return null;
}

/** Add `layer` to the layers to merge away, or explain why not. */
function addSource(doc: CadDocument, state: ActiveCommandState, layer: Layer): CommandActionResult {
  const sources = state.layerMerge?.sources ?? [];
  const refusal = sourceRefusal(layer, sources);
  if (refusal) return { nextState: state, logs: [refusal], expectText: true };
  const next = [...sources, layer.name];
  return { nextState: sourceState(doc, next), selection: highlight(doc, next), expectText: true };
}

function chooseTarget(doc: CadDocument, state: ActiveCommandState, layer: Layer): CommandActionResult {
  const sources = state.layerMerge?.sources ?? [];
  if (sources.some((s) => key(s) === key(layer.name))) {
    return {
      nextState: state,
      logs: [historyLine('LAYMRG: "{layer}" is a layer you merge away. Choose the layer that stays.', { layer: layer.name })],
      expectText: true,
    };
  }
  return confirm(doc, sources, layer.name);
}

const pickable = (doc: CadDocument) => (e: CadEntity) => isEntityVisible(e, doc);

export function tryStartLayerMergeCommand(cmd: string, doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult | null {
  if (cmd !== LAYMRG) return null;
  if (doc.layers.length < 2 || doc.layers.every((l) => isProtected(l.name))) {
    return { nextState: null, executed: true, logs: ['LAYMRG: The drawing has no layer that can be merged away. Layer 0 and DEFPOINTS always stay.'] };
  }
  if (selectedIds.size > 0) {
    // Noun-first: the layers of the selected objects are merged away.
    const logs: string[] = [];
    const sources: string[] = [];
    for (const e of doc.entities) {
      if (!selectedIds.has(e.id)) continue;
      const layer = findLayer(doc, e.layer);
      if (!layer || sources.some((s) => key(s) === key(layer.name))) continue;
      const refusal = sourceRefusal(layer, sources);
      if (refusal) {
        if (!logs.includes(refusal)) logs.push(refusal);
        continue;
      }
      sources.push(layer.name);
    }
    if (sources.length > 0) return toTarget(doc, sources, logs);
    return { nextState: sourceState(doc, []), selection: new Set(), logs, expectText: true };
  }
  return { nextState: sourceState(doc, []), expectText: true };
}

/** True in the name steps, where a space is part of a layer name ("Walls new"). */
export function isLayerMergeTextStep(state: ActiveCommandState | null): boolean {
  return Boolean(state && state.name === LAYMRG && (state.mode === LAYMRG_SOURCE || state.mode === LAYMRG_TARGET));
}

/** True in the steps where a click picks an object (raw click, no object snap). */
export function isLayerMergePickStep(state: ActiveCommandState): boolean {
  return state.name === LAYMRG && (state.mode === LAYMRG_SOURCE || state.mode === LAYMRG_TARGET);
}

export function tryHandleLayerMergePoint(state: ActiveCommandState, pt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult | null {
  if (state.name !== LAYMRG) return null;
  if (state.mode === LAYMRG_CONFIRM) {
    return { nextState: state, logs: ['LAYMRG: Press Enter to merge, or Esc to cancel.'] };
  }
  const hit = pickBestEntity(doc, pt, pickTol, pickable(doc));
  const layer = hit ? findLayer(doc, hit.layer) : undefined;
  if (!layer) {
    return { nextState: state, logs: ['LAYMRG: No object there. Click an object on the layer, or type the layer name.'], expectText: true };
  }
  return state.mode === LAYMRG_SOURCE ? addSource(doc, state, layer) : chooseTarget(doc, state, layer);
}

export function tryHandleLayerMergeInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult | null {
  if (state.name !== LAYMRG) return null;
  const typed = rawInput.trim();
  const sources = state.layerMerge?.sources ?? [];
  if (state.mode === LAYMRG_CONFIRM) {
    const up = typed.toUpperCase();
    const target = state.layerMerge?.target;
    if (up === 'N' || up === 'NO') {
      return { nextState: null, executed: true, selection: new Set(), logs: ['LAYMRG: Nothing was merged.'] };
    }
    if (up !== '' && up !== 'Y' && up !== 'YES') return { nextState: state, logs: ['LAYMRG: Type Y to merge or N to cancel.'] };
    if (!target || sources.length === 0) return { nextState: null, logs: ['LAYMRG: Nothing was merged.'] };
    const merge = (d: CadDocument) => sources.reduce((acc, s) => layerMerge(acc, s, target), d);
    const moved = highlight(doc, sources);
    return {
      nextState: null,
      executed: true,
      docPatch: merge,
      pushUndo: true,
      selection: moved,
      logs: [sources.length === 1
        ? historyLine('LAYMRG: Merged layer "{layer}" into "{target}".', { layer: sources[0], target })
        : historyLine('LAYMRG: Merged layers {layers} into "{target}".', { layers: layerList(sources), target })],
    };
  }
  if (state.mode === LAYMRG_SOURCE) {
    if (typed === '') {
      if (sources.length === 0) {
        return { nextState: state, logs: ['LAYMRG: Click an object on the layer to merge away, or type the layer name. Esc cancels.'], expectText: true };
      }
      return toTarget(doc, sources);
    }
    const layer = findLayer(doc, typed);
    if (!layer) return { nextState: state, logs: [historyLine('LAYMRG: No layer named "{name}". Type a name from the list, or click an object.', { name: typed })], expectText: true };
    return addSource(doc, state, layer);
  }
  if (state.mode === LAYMRG_TARGET) {
    const want = typed === '' ? defaultTarget(doc, sources) : typed;
    if (!want) return { nextState: state, logs: ['LAYMRG: Click an object on the layer that stays, or type its name.'], expectText: true };
    const layer = findLayer(doc, want);
    if (!layer) return { nextState: state, logs: [historyLine('LAYMRG: No layer named "{name}". Type a name from the list, or click an object.', { name: want })], expectText: true };
    return chooseTarget(doc, state, layer);
  }
  return null;
}
