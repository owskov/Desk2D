import type { CadDocument, CadEntity } from './types';
import { getLayer, isEntityLocked } from './colors';
import { historyLine, historyPart, type HistoryText } from './historyMessage';

// laast-lag-besked-01: one rule and one message for objects on locked layers, for every edit command, the Delete
// key, Ctrl+X, Ctrl+A, double-click, scripts and AI tools. An object on a locked layer is read-only: a command that
// would change or remove it leaves it out. When everything chosen is locked the command does not start, and the
// message names the layer(s); the app adds one button that unlocks them (one Undo step). When only some are locked,
// the command runs on the rest and the message gives the count. The words follow Properties ("on locked layers
// (read-only)", "… was skipped").

export interface LockedSplit {
  /** Chosen objects that can be edited. */
  editable: CadEntity[];
  /** Chosen objects on locked layers. */
  locked: CadEntity[];
  /** The locked layers as the layer table spells them, in drawing order, without repeats. */
  layers: string[];
}

/** Split the chosen objects (ids or entities) into editable ones and ones on locked layers. */
export function splitLocked(doc: CadDocument, chosen: ReadonlySet<string> | readonly CadEntity[]): LockedSplit {
  const entities = Array.isArray(chosen)
    ? (chosen as readonly CadEntity[])
    : doc.entities.filter((e) => (chosen as ReadonlySet<string>).has(e.id));
  const editable: CadEntity[] = [];
  const locked: CadEntity[] = [];
  const layers: string[] = [];
  const seen = new Set<string>();
  for (const e of entities) {
    if (!isEntityLocked(e, doc)) {
      editable.push(e);
      continue;
    }
    locked.push(e);
    const name = getLayer(doc, e.layer)?.name ?? e.layer;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      layers.push(name);
    }
  }
  return { editable, locked, layers };
}

const MAX_NAMED = 4;

/** "A", "B" and "+2" for more than four layers. */
export function lockedLayerList(layers: readonly string[]): string {
  const named = layers.slice(0, MAX_NAMED).map((l) => `"${l}"`).join(', ');
  return layers.length > MAX_NAMED ? `${named} +${layers.length - MAX_NAMED}` : named;
}

export const LOCKED_ONE = 'The object is on the locked layer "{layer}" (read-only). Unlock the layer to edit it.';
export const LOCKED_MANY_ONE_LAYER = 'The {count} selected objects are on the locked layer "{layer}" (read-only). Unlock the layer to edit them.';
export const LOCKED_MANY_LAYERS = 'The {count} selected objects are on locked layers (read-only): {layers}. Unlock the layers to edit them.';
export const SKIPPED_ONE = '1 object on a locked layer was skipped.';
export const SKIPPED_MANY = '{count} objects on locked layers were skipped.';
export const UNLOCKED_ONE = 'Unlocked layer "{layer}" — Ctrl+Z locks it again.';
export const UNLOCKED_MANY = 'Unlocked {count} layers: {layers} — Ctrl+Z locks them again.';

/** The refusal part (no command name) for chosen objects that are all on locked layers. */
export function lockedRefusalPart(split: Pick<LockedSplit, 'locked' | 'layers'>): HistoryText {
  const count = split.locked.length;
  if (count <= 1) return historyPart(LOCKED_ONE, { layer: split.layers[0] ?? '' });
  if (split.layers.length <= 1) return historyPart(LOCKED_MANY_ONE_LAYER, { count, layer: split.layers[0] ?? '' });
  return historyPart(LOCKED_MANY_LAYERS, { count, layers: lockedLayerList(split.layers) });
}

/** The skipped part (no command name) for chosen objects of which `count` are on locked layers. */
export function lockedSkippedPart(count: number): HistoryText {
  return count === 1 ? historyPart(SKIPPED_ONE) : historyPart(SKIPPED_MANY, { count });
}

const withCmd = (cmd: string | undefined, part: HistoryText): string =>
  cmd ? historyLine('{cmd}: {guidance}', { cmd, guidance: part }) : historyLine(part.key, part.vars);

/** "MOVE: The object is on the locked layer "A" (read-only). Unlock the layer to edit it." (shown translated). */
export function lockedRefusalLine(cmd: string | undefined, split: Pick<LockedSplit, 'locked' | 'layers'>): string {
  return withCmd(cmd, lockedRefusalPart(split));
}

/** "MOVE: 2 objects on locked layers were skipped." (shown translated). */
export function lockedSkippedLine(cmd: string | undefined, count: number): string {
  return withCmd(cmd, lockedSkippedPart(count));
}

/** The refusal for one clicked object on a locked layer. */
export function lockedPickLine(cmd: string | undefined, doc: CadDocument, entity: CadEntity): string {
  return lockedRefusalLine(cmd, splitLocked(doc, [entity]));
}

/** The line after the unlock button (or a script) unlocked the layers. */
export function unlockedLayersLine(layers: readonly string[]): string {
  return layers.length === 1
    ? historyLine(UNLOCKED_ONE, { layer: layers[0] })
    : historyLine(UNLOCKED_MANY, { count: layers.length, layers: lockedLayerList(layers) });
}

/** Unlock the named layers (spelled in any letter case). */
export function unlockLayers(doc: CadDocument, layers: readonly string[]): CadDocument {
  const names = new Set(layers.map((l) => l.toLowerCase()));
  return { ...doc, layers: doc.layers.map((l) => (l.locked && names.has(l.name.toLowerCase()) ? { ...l, locked: false } : l)) };
}

/**
 * Edit commands that take the objects chosen before the command (noun-first) and change or remove them. COPY is one
 * of them, as in common desktop CAD: measured on a synthetic drawing, COPY ALL reports "1 was on a locked layer" and
 * copies only the unlocked object, and OFFSET refuses a locked source.
 */
export const LOCK_CHECKED_COMMANDS: ReadonlySet<string> = new Set([
  'MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'ERASE', 'EXPLODE', 'ARRAY', 'JOIN', 'ALIGN', 'DIMEDIT', 'DRAWORDER',
]);
