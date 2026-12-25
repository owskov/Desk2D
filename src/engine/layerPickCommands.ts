/**
 * Verb-first & noun-first layer commands (lagkommandoer-vaelg / K5):
 *   - LAYMCUR, LAYFRZ, LAYOFF, LAYLCK, LAYULK, LAYISO:
 *       * Verb-first (0 selected): ask to click an object on the target layer; empty clicks report clearly and stay active.
 *       * Noun-first (≥1 selected): act immediately on the selected object(s), including objects on locked layers.
 *       * LAYFRZ & LAYOFF in verb-first mode accept multiple objects sequentially and finish with Enter or Esc,
 *         pushing a single Undo step on the first mutation so one Ctrl+Z undoes the whole session.
 *       * Active layer guard: LAYFRZ refuses freezing the current layer (staying active in verb-first mode);
 *         LAYOFF never turns off the current layer silently and asks "[Yes/No] <No>:" with clickable Y/N chips.
 *       * Blocks & Xrefs: clicking inside a block picks the visible child's effective layer (layer 0 inherits the
 *         insert layer) and names the block; clicking inside an Xref with its own layer table acts on that Xref layer
 *         ("XrefName|Layer") and refuses LAYMCUR cleanly.
 *       * Typed coordinates (x,y) work in pick steps so .scr scripts continue to work.
 *   - LAYON & LAYTHW:
 *       * LAYON turns on off layers ONLY (host + Xref) and never thaws frozen layers.
 *       * LAYTHW thaws frozen layers ONLY (host + Xref) and never turns on off layers.
 *       * Both report exact changed count and remaining frozen/off count.
 *
 * Prompts and history lines use `historyLine` / `historyLineCount` (`cmd.history::` keys), so all 13 UI languages stay in sync.
 */

import { matBlockTransform, type Point2D } from '@geom/index';
import {
  clipEntitiesToPolygon,
  entityDistanceToPoint,
  FREEZE_CURRENT_REFUSED,
  getLayer,
  isEntityVisible,
  isHostSharedLayer,
  isolateLayerDoc,
  isolateXrefLayerDoc,
  layerMakeCurrent,
  nestedXrefLayerName,
  parseCadInput,
  pickBestEntity,
  resolveDynamicInsertEntities,
  tableNameKey,
  transformEntityByMatrix,
  xrefChildDoc,
  xrefHasOwnLayers,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type Layer,
  type XrefEntity,
} from '@core/index';
import { historyCount, historyLine, historyLineCount } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const LAYER_PICK_COMMANDS: ReadonlySet<string> = new Set([
  'LAYMCUR',
  'LAYFRZ',
  'LAYOFF',
  'LAYLCK',
  'LAYULK',
  'LAYISO',
]);

const MULTI_PICK_COMMANDS: ReadonlySet<string> = new Set(['LAYOFF', 'LAYFRZ']);
const MODE_PICK = 'PICK';
const MODE_CONFIRM_CURRENT = 'CONFIRM_CURRENT';

export type PickedLayerTarget =
  | {
      kind: 'host';
      layerName: string;
      displayName: string;
      blockName?: string;
    }
  | {
      kind: 'xref';
      xrefId: string;
      xrefName: string;
      layerName: string;
      displayName: string;
    };

function pickPrompt(cmd: string): string {
  switch (cmd) {
    case 'LAYMCUR':
      return historyLine('LAYMCUR: Click an object on the layer to make current (Esc cancels):');
    case 'LAYFRZ':
      return historyLine('LAYFRZ: Click an object on the layer to freeze (Enter or Esc when done):');
    case 'LAYOFF':
      return historyLine('LAYOFF: Click an object on the layer to turn off (Enter or Esc when done):');
    case 'LAYLCK':
      return historyLine('LAYLCK: Click an object on the layer to lock (Esc cancels):');
    case 'LAYULK':
      return historyLine('LAYULK: Click an object on the layer to unlock (Esc cancels):');
    case 'LAYISO':
      return historyLine('LAYISO: Click an object on the layer to isolate (Esc cancels):');
    default:
      return historyLine('{cmd}: Click an object on the layer (Esc cancels):', { cmd });
  }
}

function makePickState(cmd: string, undoPushed = 0): ActiveCommandState {
  return {
    name: cmd,
    step: 0,
    mode: MODE_PICK,
    prompt: pickPrompt(cmd),
    options: [],
    points: [],
    numbers: [undoPushed],
  };
}

function makeConfirmCurrentOffState(layerName: string, stayInMultiPick: boolean, undoPushed: number): ActiveCommandState {
  return {
    name: 'LAYOFF',
    step: 1,
    mode: MODE_CONFIRM_CURRENT,
    prompt: historyLine('LAYOFF: Turn off current layer "{layer}"? [Yes/No] <No>:', { layer: layerName }),
    options: [
      { label: 'Yes', labelDa: 'Ja', keyword: 'Y' },
      { label: 'No', labelDa: 'Nej', keyword: 'N' },
    ],
    points: [],
    pendingText: layerName,
    numbers: [undoPushed, stayInMultiPick ? 1 : 0],
  };
}

function findXrefLayer(xref: XrefEntity, name: string): Layer | undefined {
  if (!xref.layers?.length) return undefined;
  const k = tableNameKey(name);
  return xref.layers.find((l) => l.name === name) ?? xref.layers.find((l) => tableNameKey(l.name) === k);
}

function resolveInsertTarget(ins: InsertEntity, pt: Point2D, doc: CadDocument, pickTol: number): PickedLayerTarget {
  let children = resolveDynamicInsertEntities(ins, doc);
  if (ins.clipPolygon && ins.clipPolygon.length >= 3) {
    children = clipEntitiesToPolygon(children, ins.clipPolygon, doc);
  }
  let bestChild: CadEntity | null = null;
  let bestDist = Infinity;
  for (const ch of children) {
    if (!isEntityVisible(ch, doc)) continue;
    const d = entityDistanceToPoint(ch, pt, doc, 1);
    if (d < bestDist) {
      bestDist = d;
      bestChild = ch;
    }
  }
  const layerName = bestChild && bestDist <= pickTol * 1.5
    ? getLayer(doc, bestChild.layer).name
    : getLayer(doc, ins.layer).name;
  return {
    kind: 'host',
    layerName,
    displayName: layerName,
    blockName: ins.blockName,
  };
}

function resolveXrefTarget(xr: XrefEntity, pt: Point2D, doc: CadDocument, pickTol: number): PickedLayerTarget {
  if (xr.loaded && xr.entities.length > 0) {
    const m = matBlockTransform(xr.position, xr.rotation, xr.scaleX, xr.scaleY, { x: 0, y: 0 });
    let children = xr.entities.map((ch) => transformEntityByMatrix(ch, m));
    if (xr.clipPolygon && xr.clipPolygon.length >= 3) {
      children = clipEntitiesToPolygon(children, xr.clipPolygon, doc);
    }
    const xdoc = xrefChildDoc(doc, xr);
    let bestChild: CadEntity | null = null;
    let bestDist = Infinity;
    for (const ch of children) {
      if (!isEntityVisible(ch, xdoc)) continue;
      const d = entityDistanceToPoint(ch, pt, xdoc, 1);
      if (d < bestDist) {
        bestDist = d;
        bestChild = ch;
      }
    }
    if (bestChild && bestDist <= pickTol * 1.5) {
      if (xrefHasOwnLayers(xr) && !isHostSharedLayer(bestChild.layer)) {
        const xl = findXrefLayer(xr, bestChild.layer);
        if (xl) {
          return {
            kind: 'xref',
            xrefId: xr.id,
            xrefName: xr.name,
            layerName: xl.name,
            displayName: nestedXrefLayerName(xr.name, xl.name),
          };
        }
      }
      const hostLayer = getLayer(doc, bestChild.layer).name;
      return { kind: 'host', layerName: hostLayer, displayName: hostLayer };
    }
  }
  // Fallback: Xref frame or origin -> host layer of the Xref reference itself.
  const hostLayer = getLayer(doc, xr.layer).name;
  return { kind: 'host', layerName: hostLayer, displayName: hostLayer };
}

export function pickVisibleLayerTarget(doc: CadDocument, pt: Point2D, pickTol: number): PickedLayerTarget | null {
  const hit = pickBestEntity(doc, pt, pickTol, (e) => isEntityVisible(e, doc));
  if (!hit) return null;
  if (hit.type === 'insert') return resolveInsertTarget(hit, pt, doc, pickTol);
  if (hit.type === 'xref') return resolveXrefTarget(hit, pt, doc, pickTol);
  const layerName = getLayer(doc, hit.layer).name;
  return { kind: 'host', layerName, displayName: layerName };
}

function patchXrefLayer(
  doc: CadDocument,
  xrefId: string,
  layerName: string,
  mutate: (layer: Layer) => Layer,
  clearVisibleOverride = false,
): CadDocument {
  const k = tableNameKey(layerName);
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.type !== 'xref' || e.id !== xrefId || !e.layers?.length) return e;
      const nextLayers = e.layers.map((l) => (tableNameKey(l.name) === k ? mutate(l) : l));
      let nextOverrides = e.layerOverrides;
      if (clearVisibleOverride && nextOverrides) {
        const matched = e.layers.find((l) => tableNameKey(l.name) === k);
        const ovKey = matched?.name ?? layerName;
        if (Object.prototype.hasOwnProperty.call(nextOverrides, ovKey)) {
          const { visible: _v, ...restOv } = nextOverrides[ovKey];
          const copy = { ...nextOverrides };
          if (Object.keys(restOv).length === 0) delete copy[ovKey];
          else copy[ovKey] = restOv;
          nextOverrides = Object.keys(copy).length > 0 ? copy : undefined;
        }
      }
      return { ...e, layers: nextLayers, layerOverrides: nextOverrides };
    }),
  };
}

function isXrefLayerVisible(xr: XrefEntity, layer: Layer): boolean {
  const ov = xr.layerOverrides && Object.prototype.hasOwnProperty.call(xr.layerOverrides, layer.name)
    ? xr.layerOverrides[layer.name]
    : undefined;
  return ov?.visible ?? layer.visible;
}

function applySingleTarget(
  cmd: string,
  target: PickedLayerTarget,
  doc: CadDocument,
  stayInMultiPick: boolean,
  undoPushed: number,
): CommandActionResult {
  const shouldPushUndo = undoPushed === 0 && !doc.activeTraceId;
  const nextMultiState = (mutated: boolean): ActiveCommandState | null =>
    stayInMultiPick ? makePickState(cmd, mutated ? 1 : undoPushed) : null;

  if (cmd === 'LAYMCUR') {
    if (target.kind === 'xref') {
      return {
        nextState: stayInMultiPick ? makePickState(cmd, undoPushed) : null,
        logs: [historyLine('LAYMCUR: Cannot make Xref layer "{layer}" current.', { layer: target.displayName })],
      };
    }
    const changed = tableNameKey(doc.currentLayer) !== tableNameKey(target.layerName)
      || Boolean(doc.layers.find((l) => tableNameKey(l.name) === tableNameKey(target.layerName))?.frozen);
    return {
      nextState: null,
      docPatch: (d) => layerMakeCurrent(d, target.layerName),
      pushUndo: changed && !doc.activeTraceId,
      logs: [
        target.blockName
          ? historyLine('LAYMCUR: Current layer set to "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
          : historyLine('LAYMCUR: Current layer set to "{layer}".', { layer: target.layerName }),
      ],
    };
  }

  if (cmd === 'LAYFRZ') {
    if (target.kind === 'host' && tableNameKey(target.layerName) === tableNameKey(doc.currentLayer)) {
      return {
        nextState: nextMultiState(false),
        logs: [historyLine(FREEZE_CURRENT_REFUSED, { cmd: 'LAYFRZ', layer: doc.currentLayer })],
      };
    }
    if (target.kind === 'xref') {
      return {
        nextState: nextMultiState(true),
        docPatch: (d) => patchXrefLayer(d, target.xrefId, target.layerName, (l) => ({ ...l, frozen: true })),
        pushUndo: shouldPushUndo,
        selection: stayInMultiPick ? undefined : new Set(),
        logs: [historyLine('LAYFRZ: Froze layer "{layer}".', { layer: target.displayName })],
      };
    }
    return {
      nextState: nextMultiState(true),
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => (tableNameKey(l.name) === tableNameKey(target.layerName) ? { ...l, frozen: true } : l)),
      }),
      pushUndo: shouldPushUndo,
      selection: stayInMultiPick ? undefined : new Set(),
      logs: [
        target.blockName
          ? historyLine('LAYFRZ: Froze layer "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
          : historyLine('LAYFRZ: Froze layer "{layer}".', { layer: target.layerName }),
      ],
    };
  }

  if (cmd === 'LAYOFF') {
    if (target.kind === 'host' && tableNameKey(target.layerName) === tableNameKey(doc.currentLayer)) {
      return {
        nextState: makeConfirmCurrentOffState(target.layerName, stayInMultiPick, undoPushed),
        logs: target.blockName
          ? [historyLine('LAYOFF: Object in block "{block}" is on current layer "{layer}".', { block: target.blockName, layer: target.layerName })]
          : undefined,
      };
    }
    if (target.kind === 'xref') {
      return {
        nextState: nextMultiState(true),
        docPatch: (d) => patchXrefLayer(d, target.xrefId, target.layerName, (l) => ({ ...l, visible: false }), true),
        pushUndo: shouldPushUndo,
        logs: [historyLine('LAYOFF: Turned off layer "{layer}".', { layer: target.displayName })],
      };
    }
    return {
      nextState: nextMultiState(true),
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => (tableNameKey(l.name) === tableNameKey(target.layerName) ? { ...l, visible: false } : l)),
      }),
      pushUndo: shouldPushUndo,
      logs: [
        target.blockName
          ? historyLine('LAYOFF: Turned off layer "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
          : historyLine('LAYOFF: Turned off layer "{layer}".', { layer: target.layerName }),
      ],
    };
  }

  if (cmd === 'LAYLCK' || cmd === 'LAYULK') {
    const lock = cmd === 'LAYLCK';
    if (target.kind === 'xref') {
      return {
        nextState: null,
        docPatch: (d) => patchXrefLayer(d, target.xrefId, target.layerName, (l) => ({ ...l, locked: lock })),
        pushUndo: !doc.activeTraceId,
        logs: [
          lock
            ? historyLine('LAYLCK: Locked layer "{layer}".', { layer: target.displayName })
            : historyLine('LAYULK: Unlocked layer "{layer}".', { layer: target.displayName }),
        ],
      };
    }
    return {
      nextState: null,
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => (tableNameKey(l.name) === tableNameKey(target.layerName) ? { ...l, locked: lock } : l)),
      }),
      pushUndo: !doc.activeTraceId,
      logs: [
        lock
          ? (target.blockName
              ? historyLine('LAYLCK: Locked layer "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
              : historyLine('LAYLCK: Locked layer "{layer}".', { layer: target.layerName }))
          : (target.blockName
              ? historyLine('LAYULK: Unlocked layer "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
              : historyLine('LAYULK: Unlocked layer "{layer}".', { layer: target.layerName })),
      ],
    };
  }

  // LAYISO
  if (target.kind === 'xref') {
    return {
      nextState: null,
      docPatch: (d) => isolateXrefLayerDoc(d, target.xrefId, target.layerName),
      pushUndo: !doc.activeTraceId,
      logs: [historyLine('LAYISO: Isolated layer "{layer}".', { layer: target.displayName })],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => isolateLayerDoc(d, target.layerName),
    pushUndo: !doc.activeTraceId,
    logs: [
      target.blockName
        ? historyLine('LAYISO: Isolated layer "{layer}" (from block "{block}").', { layer: target.layerName, block: target.blockName })
        : historyLine('LAYISO: Isolated layer "{layer}".', { layer: target.layerName }),
    ],
  };
}

function runLayOn(doc: CadDocument): CommandActionResult {
  let turnedOn = 0;
  let remainingFrozen = 0;

  for (const l of doc.layers) {
    if (!l.visible) turnedOn++;
    if (l.frozen) remainingFrozen++;
  }
  for (const e of doc.entities) {
    if (e.type !== 'xref' || !e.layers?.length) continue;
    for (const xl of e.layers) {
      if (!isXrefLayerVisible(e, xl)) turnedOn++;
      if (xl.frozen) remainingFrozen++;
    }
  }

  const remaining = historyCount(remainingFrozen, '1 frozen remaining', '{count} frozen remaining');
  const log = turnedOn > 0
    ? (remainingFrozen > 0
        ? historyLineCount(
            turnedOn,
            'LAYON: Turned on 1 layer ({remaining} — use LAYTHW to thaw).',
            'LAYON: Turned on {count} layers ({remaining} — use LAYTHW to thaw).',
            { remaining },
          )
        : historyLineCount(
            turnedOn,
            'LAYON: Turned on 1 layer ({remaining}).',
            'LAYON: Turned on {count} layers ({remaining}).',
            { remaining },
          ))
    : (remainingFrozen > 0
        ? historyLine('LAYON: All layers are already on ({remaining} — use LAYTHW to thaw).', { remaining })
        : historyLine('LAYON: All layers are already on ({remaining}).', { remaining }));

  if (turnedOn === 0 && !doc.layerIsolation) {
    return { nextState: null, logs: [log] };
  }

  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      layers: d.layers.map((l) => (l.visible ? l : { ...l, visible: true })),
      entities: d.entities.map((e) => {
        if (e.type !== 'xref' || !e.layers?.length) return e;
        let changed = false;
        const nextLayers = e.layers.map((xl) => {
          if (!xl.visible) {
            changed = true;
            return { ...xl, visible: true };
          }
          return xl;
        });
        let nextOverrides = e.layerOverrides;
        if (nextOverrides) {
          const copy = { ...nextOverrides };
          let ovChanged = false;
          for (const [k, ov] of Object.entries(copy)) {
            if (ov.visible === false) {
              ovChanged = true;
              const { visible: _v, ...rest } = ov;
              if (Object.keys(rest).length === 0) delete copy[k];
              else copy[k] = rest;
            }
          }
          if (ovChanged) {
            changed = true;
            nextOverrides = Object.keys(copy).length > 0 ? copy : undefined;
          }
        }
        return changed ? { ...e, layers: nextLayers, layerOverrides: nextOverrides } : e;
      }),
      layerIsolation: undefined,
    }),
    pushUndo: !doc.activeTraceId,
    logs: [log],
  };
}

function runLayThw(doc: CadDocument): CommandActionResult {
  let thawed = 0;
  let remainingOff = 0;

  for (const l of doc.layers) {
    if (l.frozen) thawed++;
    if (!l.visible) remainingOff++;
  }
  for (const e of doc.entities) {
    if (e.type !== 'xref' || !e.layers?.length) continue;
    for (const xl of e.layers) {
      if (xl.frozen) thawed++;
      if (!isXrefLayerVisible(e, xl)) remainingOff++;
    }
  }

  const remaining = historyCount(remainingOff, '1 off remaining', '{count} off remaining');
  const log = thawed > 0
    ? (remainingOff > 0
        ? historyLineCount(
            thawed,
            'LAYTHW: Thawed 1 layer ({remaining} — use LAYON to turn on).',
            'LAYTHW: Thawed {count} layers ({remaining} — use LAYON to turn on).',
            { remaining },
          )
        : historyLineCount(
            thawed,
            'LAYTHW: Thawed 1 layer ({remaining}).',
            'LAYTHW: Thawed {count} layers ({remaining}).',
            { remaining },
          ))
    : (remainingOff > 0
        ? historyLine('LAYTHW: No frozen layers to thaw ({remaining} — use LAYON to turn on).', { remaining })
        : historyLine('LAYTHW: No frozen layers to thaw ({remaining}).', { remaining }));

  if (thawed === 0) {
    return { nextState: null, logs: [log] };
  }

  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      layers: d.layers.map((l) => (l.frozen ? { ...l, frozen: false } : l)),
      entities: d.entities.map((e) => {
        if (e.type !== 'xref' || !e.layers?.length) return e;
        if (!e.layers.some((xl) => xl.frozen)) return e;
        return { ...e, layers: e.layers.map((xl) => (xl.frozen ? { ...xl, frozen: false } : xl)) };
      }),
    }),
    pushUndo: !doc.activeTraceId,
    logs: [log],
  };
}

export function isLayerPickStep(state: ActiveCommandState | null): boolean {
  return Boolean(state && LAYER_PICK_COMMANDS.has(state.name) && state.mode === MODE_PICK);
}

export function tryStartLayerPickCommand(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  if (cmd === 'LAYON') return runLayOn(doc);
  if (cmd === 'LAYTHW') return runLayThw(doc);
  if (!LAYER_PICK_COMMANDS.has(cmd)) return null;

  if ((cmd === 'LAYLCK' || cmd === 'LAYULK') && doc.activeTraceId) {
    return {
      nextState: null,
      logs: ['TRACE mode active: base drawing is protected (read-only). Exit Trace to lock or unlock base layers.'],
    };
  }

  // Verb-first when nothing is selected: prompt to click an object on a layer.
  if (selectedIds.size === 0) {
    return { nextState: makePickState(cmd, 0) };
  }

  // Noun-first: collect distinct layers from all selected entities (including locked layers!).
  const selected = doc.entities.filter((e) => selectedIds.has(e.id));
  if (selected.length === 0) {
    return { nextState: makePickState(cmd, 0) };
  }

  const uniqueLayers: string[] = [];
  const seen = new Set<string>();
  for (const e of selected) {
    const canon = getLayer(doc, e.layer).name;
    const k = tableNameKey(canon);
    if (!seen.has(k)) {
      seen.add(k);
      uniqueLayers.push(canon);
    }
  }

  // Single-layer or single-target commands (LAYMCUR / LAYISO): act on the first selected object's layer.
  if (uniqueLayers.length === 1 || cmd === 'LAYMCUR' || cmd === 'LAYISO') {
    const target: PickedLayerTarget = { kind: 'host', layerName: uniqueLayers[0], displayName: uniqueLayers[0] };
    return applySingleTarget(cmd, target, doc, false, 0);
  }

  // Multi-layer noun-first for LAYOFF / LAYFRZ / LAYLCK / LAYULK: act on all selected layers in one Undo step.
  const currentKey = tableNameKey(doc.currentLayer);
  const nonCurrent = uniqueLayers.filter((n) => tableNameKey(n) !== currentKey);
  const includesCurrent = nonCurrent.length < uniqueLayers.length;

  if (cmd === 'LAYFRZ') {
    const logs: string[] = [];
    if (includesCurrent) logs.push(historyLine(FREEZE_CURRENT_REFUSED, { cmd: 'LAYFRZ', layer: doc.currentLayer }));
    if (nonCurrent.length === 0) return { nextState: null, logs };
    const freezeSet = new Set(nonCurrent.map(tableNameKey));
    for (const l of nonCurrent) logs.push(historyLine('LAYFRZ: Froze layer "{layer}".', { layer: l }));
    return {
      nextState: null,
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => (freezeSet.has(tableNameKey(l.name)) ? { ...l, frozen: true } : l)),
      }),
      pushUndo: !doc.activeTraceId,
      selection: new Set(),
      logs,
    };
  }

  if (cmd === 'LAYOFF') {
    const logs: string[] = [];
    const offSet = new Set(nonCurrent.map(tableNameKey));
    for (const l of nonCurrent) logs.push(historyLine('LAYOFF: Turned off layer "{layer}".', { layer: l }));
    const currentCanon = getLayer(doc, doc.currentLayer).name;
    if (includesCurrent) {
      return {
        nextState: makeConfirmCurrentOffState(currentCanon, false, nonCurrent.length > 0 ? 1 : 0),
        docPatch: nonCurrent.length > 0
          ? (d) => ({
              ...d,
              layers: d.layers.map((l) => (offSet.has(tableNameKey(l.name)) ? { ...l, visible: false } : l)),
            })
          : undefined,
        pushUndo: nonCurrent.length > 0 && !doc.activeTraceId,
        logs: logs.length > 0 ? logs : undefined,
      };
    }
    return {
      nextState: null,
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => (offSet.has(tableNameKey(l.name)) ? { ...l, visible: false } : l)),
      }),
      pushUndo: !doc.activeTraceId,
      logs,
    };
  }

  // LAYLCK / LAYULK on multiple preselected layers
  const lock = cmd === 'LAYLCK';
  const targetSet = new Set(uniqueLayers.map(tableNameKey));
  const logs = uniqueLayers.map((l) =>
    lock
      ? historyLine('LAYLCK: Locked layer "{layer}".', { layer: l })
      : historyLine('LAYULK: Unlocked layer "{layer}".', { layer: l }),
  );
  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      layers: d.layers.map((l) => (targetSet.has(tableNameKey(l.name)) ? { ...l, locked: lock } : l)),
    }),
    pushUndo: !doc.activeTraceId,
    logs,
  };
}

export function tryHandleLayerPickPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (!LAYER_PICK_COMMANDS.has(state.name)) return null;

  if (state.mode === MODE_CONFIRM_CURRENT) {
    const layer = state.pendingText ?? doc.currentLayer;
    return {
      nextState: state,
      logs: [historyLine('LAYOFF: Type Y to turn off current layer "{layer}" or N to keep it on.', { layer })],
    };
  }

  const target = pickVisibleLayerTarget(doc, pt, pickTol);
  if (!target) {
    return {
      nextState: state,
      logs: [historyLine('{cmd}: No object there. Click an object on a layer, or press Enter or Esc to finish.', { cmd: state.name })],
    };
  }

  const stayInMultiPick = MULTI_PICK_COMMANDS.has(state.name);
  const undoPushed = state.numbers?.[0] ?? 0;
  return applySingleTarget(state.name, target, doc, stayInMultiPick, undoPushed);
}

export function tryHandleLayerPickInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
  pickTol: number,
): CommandActionResult | null {
  if (!LAYER_PICK_COMMANDS.has(state.name)) return null;
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();

  if (state.mode === MODE_CONFIRM_CURRENT) {
    const layer = state.pendingText ?? doc.currentLayer;
    const stayInMultiPick = (state.numbers?.[1] ?? 0) === 1;
    const undoPushed = state.numbers?.[0] ?? 0;

    if (upper === '' || upper === 'N' || upper === 'NO') {
      return {
        nextState: stayInMultiPick ? makePickState('LAYOFF', undoPushed) : null,
        logs: [historyLine('LAYOFF: Kept current layer "{layer}" on.', { layer })],
      };
    }
    if (upper === 'Y' || upper === 'YES') {
      return {
        nextState: stayInMultiPick ? makePickState('LAYOFF', 1) : null,
        docPatch: (d) => ({
          ...d,
          layers: d.layers.map((l) => (tableNameKey(l.name) === tableNameKey(layer) ? { ...l, visible: false } : l)),
        }),
        pushUndo: undoPushed === 0 && !doc.activeTraceId,
        logs: [historyLine('LAYOFF: Turned off current layer "{layer}".', { layer })],
      };
    }
    return {
      nextState: state,
      logs: [historyLine('LAYOFF: Type Y to turn off current layer "{layer}" or N to keep it on.', { layer })],
    };
  }

  // Enter exits the pick step cleanly.
  if (trimmed === '') {
    return { nextState: null };
  }

  // Allow typed coordinates (e.g. from .scr scripts: LAYOFF 50,30) to pick an object at that point.
  const parsed = parseCadInput(trimmed, state.basePoint, cursorWorld, doc.ucs);
  if (parsed.kind === 'point') {
    return tryHandleLayerPickPoint(state, parsed.point, doc, pickTol);
  }

  return {
    nextState: state,
    logs: [historyLine('{cmd}: Click an object on a layer, type x,y coordinates, or press Enter or Esc to finish.', { cmd: state.name })],
  };
}
