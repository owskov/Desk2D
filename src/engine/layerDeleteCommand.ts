/**
 * LAYDEL (Layer Delete, Core): delete the layer of the selected object. slet-lag-spoerg-01: the command first says how
 * many objects the layer holds and whether they are hidden (layer off or frozen, or frozen in viewports) or locked,
 * then asks: Delete the layer and its objects, Move the objects to another layer, or Cancel.
 *
 * Steps:
 *   1. [Delete/Move/Cancel] <Cancel>. Enter cancels, so a script that ends here deletes nothing. A command name typed
 *      here (the next line of a script) cancels and starts that command, as in AUDIT, so a script never hangs.
 *   2. Move: the layer for the objects <0>. A chip, a typed name or Enter for layer 0. When the objects are hidden and
 *      the chosen layer is on, the result says they are visible now.
 * Everything is one Undo step. Layer 0 is refused as before; the current layer is deleted and 0 becomes current.
 *
 * Lines are written with `historyLine`, so prompts and history are shown in every UI language (cmd.history:: keys).
 */

import {
  layerContent,
  xrefHasLayer,
  XREF_LAYER_UNCHANGED_NOTE,
  layerContentHidden,
  layerDeleteForce,
  layerMerge,
  resolveCommandName,
  tableNameKey,
  type CadDocument,
  type Layer,
  type LayerContent,
} from '@core/index';
import { historyLine, historyLineCount } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { startCommand } from './commandRunner';

export const LAYDEL = 'LAYDEL';
export const LAYDEL_CHOICE = 'LAYDEL_CHOICE';
export const LAYDEL_TARGET = 'LAYDEL_TARGET';

const MAX_CHIPS = 6;

function findLayer(doc: CadDocument, name: string): Layer | undefined {
  const k = tableNameKey(name);
  if (!k) return undefined;
  return doc.layers.find((l) => l.name === name.trim()) ?? doc.layers.find((l) => tableNameKey(l.name) === k);
}

/** The history lines that describe the layer's content: counts, then hidden and locked. */
export function layerDeleteContentLines(layer: string, c: LayerContent): string[] {
  const lines = [historyLineCount(c.total,
    'LAYDEL: Layer "{layer}" has 1 object ({model} in the drawing, {sheets} on sheets, {blocks} inside blocks).',
    'LAYDEL: Layer "{layer}" has {count} objects ({model} in the drawing, {sheets} on sheets, {blocks} inside blocks).',
    { layer, model: c.model, sheets: c.sheets, blocks: c.blocks })];
  if (c.off && c.frozen) lines.push('LAYDEL: The layer is off and frozen, so its objects are hidden now.');
  else if (c.off) lines.push('LAYDEL: The layer is off, so its objects are hidden now.');
  else if (c.frozen) lines.push('LAYDEL: The layer is frozen, so its objects are hidden now.');
  if (c.viewportsFrozen > 0) {
    lines.push(historyLineCount(c.viewportsFrozen, 'LAYDEL: The layer is frozen in 1 viewport.', 'LAYDEL: The layer is frozen in {count} viewports.'));
  }
  if (c.locked) lines.push('LAYDEL: The layer is locked.');
  return lines;
}

function choiceState(layer: string): ActiveCommandState {
  return {
    name: LAYDEL,
    step: 0,
    mode: LAYDEL_CHOICE,
    prompt: historyLine('LAYDEL: Delete layer "{layer}" and its objects, or move the objects to another layer? [Delete/Move/Cancel] <Cancel>:', { layer }),
    options: [
      { label: 'Delete', labelDa: 'Slet', keyword: 'D' },
      { label: 'Move', labelDa: 'Flyt', keyword: 'M' },
      { label: 'Cancel', labelDa: 'Annuller', keyword: 'C' },
    ],
    points: [],
    pendingText: layer,
  };
}

function targetState(doc: CadDocument, layer: string): ActiveCommandState {
  const names = doc.layers.map((l) => l.name).filter((n) => tableNameKey(n) !== tableNameKey(layer));
  const ordered = names.includes('0') ? ['0', ...names.filter((n) => n !== '0')] : names;
  return {
    name: LAYDEL,
    step: 1,
    mode: LAYDEL_TARGET,
    prompt: historyLine('LAYDEL: Move the objects of "{layer}" to which layer? Type its name <0>:', { layer }),
    options: ordered.slice(0, MAX_CHIPS).map((n) => ({ label: n, labelDa: n, keyword: n })),
    points: [],
    pendingText: layer,
  };
}

/** LAYDEL on `layer` (the layer of the selected object, as the table spells it). */
export function unchangedXrefLines(doc: CadDocument, layer: string): string[] {
  return xrefHasLayer(doc, layer) ? [historyLine(XREF_LAYER_UNCHANGED_NOTE, { cmd: 'LAYDEL', layer })] : [];
}

export function startLayerDelete(doc: CadDocument, layer: string): CommandActionResult {
  const content = layerContent(doc, layer);
  if (content.total === 0) {
    return {
      nextState: null,
      executed: true,
      docPatch: (d) => layerDeleteForce(d, layer),
      pushUndo: true,
      selection: new Set(),
      logs: [historyLine('LAYDEL: Deleted layer "{layer}". It had no objects.', { layer }), ...unchangedXrefLines(doc, layer)],
    };
  }
  return { nextState: choiceState(layer), logs: layerDeleteContentLines(layer, content), expectText: true };
}

/** True in the layer-name step, where a space is part of a layer name ("Walls new"). */
export function isLayerDeleteTextStep(state: ActiveCommandState | null): boolean {
  return Boolean(state && state.name === LAYDEL && state.mode === LAYDEL_TARGET);
}

const NOTHING = 'LAYDEL: Nothing was deleted.';

/** A command typed instead of an answer (the next line of a script): cancel and start it. */
function cancelInto(typed: string, doc: CadDocument, selection: ReadonlySet<string>): CommandActionResult | null {
  const next = resolveCommandName(typed, doc.customAliases);
  if (!next) return null;
  const res = startCommand(next, doc, selection);
  return { ...res, logs: [NOTHING, ...(res.logs ?? [])] };
}

export function tryHandleLayerDeleteInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  selection: ReadonlySet<string> = new Set(),
): CommandActionResult | null {
  if (state.name !== LAYDEL || (state.mode !== LAYDEL_CHOICE && state.mode !== LAYDEL_TARGET)) return null;
  const typed = rawInput.trim();
  const up = typed.toUpperCase();
  const layer = state.pendingText ?? '';
  if (!findLayer(doc, layer)) return { nextState: null, logs: [NOTHING] };
  if (state.mode === LAYDEL_CHOICE) {
    if (up === '' || up === 'C' || up === 'CANCEL' || up === 'N' || up === 'NO') {
      return { nextState: null, executed: true, logs: [NOTHING] };
    }
    if (up === 'D' || up === 'DELETE' || up === 'Y' || up === 'YES') {
      return {
        nextState: null,
        executed: true,
        docPatch: (d) => layerDeleteForce(d, layer),
        pushUndo: true,
        selection: new Set(),
        logs: [layerDeleteResultLine(doc, layer), ...unchangedXrefLines(doc, layer)],
      };
    }
    if (up === 'M' || up === 'MOVE') {
      return { nextState: targetState(doc, layer), expectText: true };
    }
    return cancelInto(typed, doc, selection)
      ?? { nextState: state, logs: ['LAYDEL: Type D to delete, M to move or C to cancel (Enter = Cancel).'], expectText: true };
  }
  // LAYDEL_TARGET
  const target = findLayer(doc, typed === '' ? '0' : typed);
  if (!target) {
    return cancelInto(typed, doc, selection)
      ?? { nextState: state, logs: [historyLine('LAYDEL: No layer named "{name}". Type a name from the list.', { name: typed })], expectText: true };
  }
  if (tableNameKey(target.name) === tableNameKey(layer)) {
    return { nextState: state, logs: [historyLine('LAYDEL: The objects are on "{layer}". Choose another layer.', { layer })], expectText: true };
  }
  return {
    nextState: null,
    executed: true,
    docPatch: (d) => layerMerge(d, layer, target.name),
    pushUndo: true,
    selection: new Set(),
    logs: layerMoveResultLines(doc, layer, target.name),
  };
}

/** The history after moving the objects of `layer` to `target`: the count, then what became visible or editable. */
export function layerMoveResultLines(doc: CadDocument, layer: string, target: string): string[] {
  const content = layerContent(doc, layer);
  const targetLayer = findLayer(doc, target);
  const lines = [historyLineCount(content.total,
    'LAYDEL: Moved 1 object to "{target}" and deleted layer "{layer}".',
    'LAYDEL: Moved {count} objects to "{target}" and deleted layer "{layer}".', { layer, target })];
  if (targetLayer && layerContentHidden(content) && targetLayer.visible && !targetLayer.frozen) {
    lines.push(historyLine('LAYDEL: The objects were hidden. They are visible now on "{target}".', { target }));
  }
  if (targetLayer && content.locked && !targetLayer.locked) {
    lines.push(historyLine('LAYDEL: The objects were locked. They can be changed now on "{target}".', { target }));
  }
  if (tableNameKey(doc.currentLayer) === tableNameKey(layer)) {
    lines.push(`Current layer set to "${target}".`);
  }
  return [...lines, ...unchangedXrefLines(doc, layer)];
}

/** The history after deleting `layer` with its objects. */
export function layerDeleteResultLine(doc: CadDocument, layer: string): string {
  return historyLineCount(layerContent(doc, layer).total,
    'LAYDEL: Deleted layer "{layer}" and its 1 object. Ctrl+Z undoes this.',
    'LAYDEL: Deleted layer "{layer}" and its {count} objects. Ctrl+Z undoes this.', { layer });
}
