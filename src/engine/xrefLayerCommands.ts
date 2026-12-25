/**
 * xref-lag-i-laglisten-01: LAYFRZ and LAYOFF by a click, also on an object inside an Xref.
 *
 * Facit (other CAD programs, LAYFRZ "Block nesting level = Block"): a click on an object nested in an Xref freezes or
 * turns off that object's own layer, `x|A`, exactly as the layer list does; a click on a host object, its host layer.
 * With nothing selected (verb-first) or an Xref selected, the command asks for that click; Enter or Esc ends it.
 */

import { matBlockTransform, type Point2D } from '@geom/index';
import {
  FREEZE_CURRENT_REFUSED,
  getLayer,
  isEntityVisible,
  isHostSharedLayer,
  layerFreezeByEntity,
  nestedXrefLayerName,
  pickBestEntity,
  setXrefLayerProps,
  transformEntityByMatrix,
  xrefChildDoc,
  type CadDocument,
  type CadEntity,
  type XrefEntity,
} from '@core/index';
import { historyLine } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

const PICK_MODE = 'XREF_LAYER_PICK';
const PICK_COMMANDS = new Set(['LAYFRZ', 'LAYOFF']);

/** A layer a click names: a host layer, or the layer of an object inside an Xref (`x|A`). */
export type PickedLayer = { kind: 'host'; name: string } | { kind: 'xref'; xref: XrefEntity; source: string; qualified: string };

/** The object of the Xref under the point, in drawing coordinates, drawn with the Xref's layers; undefined if none. */
function xrefChildAt(doc: CadDocument, xref: XrefEntity, pt: Point2D, tol: number): CadEntity | undefined {
  if (!xref.loaded) return undefined;
  const xdoc = xrefChildDoc(doc, xref);
  const m = matBlockTransform(xref.position, xref.rotation, xref.scaleX, xref.scaleY, { x: 0, y: 0 });
  const placed: CadEntity[] = [];
  for (const ch of xref.entities) if (isEntityVisible(ch, xdoc)) placed.push(transformEntityByMatrix(ch, m));
  return pickBestEntity({ ...xdoc, entities: placed }, pt, tol) ?? undefined;
}

/** The layer a click on `pt` names, looking inside an Xref for the object hit there. */
export function pickedLayerAt(doc: CadDocument, pt: Point2D, tol: number): PickedLayer | undefined {
  const hit = pickBestEntity(doc, pt, tol, (e) => isEntityVisible(e, doc));
  if (!hit) return undefined;
  if (hit.type === 'xref') {
    const child = xrefChildAt(doc, hit, pt, tol);
    if (child && !isHostSharedLayer(child.layer || '0')) {
      const source = child.layer;
      return { kind: 'xref', xref: hit, source, qualified: nestedXrefLayerName(hit.name, source) };
    }
    if (child) return { kind: 'host', name: getLayer(doc, child.layer || '0').name };
  }
  return { kind: 'host', name: getLayer(doc, hit.layer).name };
}

function pickState(cmd: string): ActiveCommandState {
  return {
    name: cmd,
    step: 0,
    mode: PICK_MODE,
    prompt: cmd === 'LAYFRZ'
      ? historyLine('LAYFRZ: Click an object on the layer to freeze (also inside an Xref), or press Enter to finish:')
      : historyLine('LAYOFF: Click an object on the layer to turn off (also inside an Xref), or press Enter to finish:'),
    options: [],
    points: [],
  };
}

/**
 * LAYFRZ / LAYOFF with nothing selected, or with an Xref selected (whose layer inside it is meant): ask for a click.
 * Other selections keep the noun-first rule (the selected object's layer).
 */
export function tryStartXrefLayerPick(cmd: string, doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult | null {
  if (!PICK_COMMANDS.has(cmd)) return null;
  if (selectedIds.size > 0) {
    const first = doc.entities.find((e) => selectedIds.has(e.id));
    if (!first || first.type !== 'xref') return null;
  }
  return { nextState: pickState(cmd), selection: new Set() };
}

export function isXrefLayerPickStep(state: ActiveCommandState | null): boolean {
  return Boolean(state && state.mode === PICK_MODE && PICK_COMMANDS.has(state.name));
}

export function tryHandleXrefLayerPickPoint(state: ActiveCommandState, pt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult | null {
  if (!isXrefLayerPickStep(state)) return null;
  const cmd = state.name;
  const picked = pickedLayerAt(doc, pt, pickTol);
  if (!picked) {
    return { nextState: state, logs: [historyLine('{cmd}: No object there. Click an object on the layer, or press Enter to finish.', { cmd })] };
  }
  if (picked.kind === 'xref') {
    const patch = cmd === 'LAYFRZ' ? { frozen: true } : { visible: false };
    return {
      nextState: state,
      docPatch: (d) => setXrefLayerProps(d, picked.xref.name, [picked.source], patch),
      pushUndo: true,
      logs: [cmd === 'LAYFRZ'
        ? historyLine('LAYFRZ: Froze layer "{layer}".', { layer: picked.qualified })
        : historyLine('LAYOFF: Turned off layer "{layer}".', { layer: picked.qualified })],
    };
  }
  const layer = picked.name;
  if (cmd === 'LAYFRZ') {
    if (layer.toLowerCase() === doc.currentLayer.toLowerCase()) {
      return { nextState: state, logs: [historyLine(FREEZE_CURRENT_REFUSED, { cmd, layer: doc.currentLayer })] };
    }
    return {
      nextState: state,
      docPatch: (d) => layerFreezeByEntity(d, layer),
      pushUndo: true,
      logs: [historyLine('LAYFRZ: Froze layer "{layer}".', { layer })],
    };
  }
  return {
    nextState: state,
    docPatch: (d) => ({ ...d, layers: d.layers.map((l) => (l.name === layer ? { ...l, visible: false } : l)) }),
    pushUndo: !doc.activeTraceId,
    logs: [historyLine('LAYOFF: Turned off layer "{layer}".', { layer })],
  };
}

export function tryHandleXrefLayerPickInput(state: ActiveCommandState, rawInput: string): CommandActionResult | null {
  if (!isXrefLayerPickStep(state)) return null;
  const up = rawInput.trim().toUpperCase();
  if (up === '' || up === 'DONE' || up === 'EXIT') return { nextState: null };
  return { nextState: state, logs: [historyLine('{cmd}: Click an object on the layer, or press Enter to finish.', { cmd: state.name })] };
}
