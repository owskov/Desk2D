/**
 * FINDBLOCKS (Insert › Find Blocks, Preview): select one copy of repeated geometry, Desk2D finds every exact copy
 * (moved and/or rotated, never mirrored or scaled) and turns them all into insertions of one new block.
 *
 * Steps: pick objects (verb-first) → search → "Block name <Block_n> or [Tolerance]" with the copies highlighted → one
 * Undo step that replaces the selection and every copy with inserts. Esc before the name step leaves the drawing as
 * it was. English text here is translated for display in `commandDisplay.ts` (findBlocksText).
 */

import {
  boundsOfEntities,
  convertFindBlocksResult,
  findIdenticalGroups,
  isValidFindBlocksName,
  nextFindBlocksName,
  parseCommandNumber,
  type CadDocument,
  type FindBlocksResult,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { createVerbFirstPickState } from './annotatePlacement';

export const FINDBLOCKS = 'FINDBLOCKS';
const NAME_MODE = 'FINDBLOCKS_NAME';
const TOL_MODE = 'FINDBLOCKS_TOL';

/** Tolerance as typed back to the user: three significant digits, no float noise. */
export function formatFindBlocksTolerance(tol: number): string {
  return String(Number(tol.toPrecision(3)));
}

function pickState(note?: string, keepIds: readonly string[] = []): CommandActionResult {
  return createVerbFirstPickState(FINDBLOCKS, 'one copy of the repeated geometry', note, keepIds);
}

function nameState(result: FindBlocksResult, doc: CadDocument): ActiveCommandState {
  const name = nextFindBlocksName(doc);
  return {
    name: FINDBLOCKS,
    step: 1,
    mode: NAME_MODE,
    prompt: `FINDBLOCKS: Copies found: ${result.matches.length} (highlighted). Block name <${name}> or [Tolerance]:`,
    options: [
      { label: 'Create Block', keyword: 'CONVERT' },
      { label: 'Tolerance', keyword: 'T' },
    ],
    points: [],
    entityIds: [...result.seedIds],
    numbers: [result.tolerance],
    pendingText: name,
  };
}

function toleranceState(seedIds: readonly string[], current: number, suggested: number, noneFound: boolean): ActiveCommandState {
  const shown = formatFindBlocksTolerance(suggested);
  return {
    name: FINDBLOCKS,
    step: 2,
    mode: TOL_MODE,
    prompt: noneFound
      ? `FINDBLOCKS: No copies found. Enter a larger tolerance <${shown}>, or press Esc:`
      : `FINDBLOCKS: Enter the tolerance in drawing units <${shown}>:`,
    options: [],
    points: [],
    entityIds: [...seedIds],
    numbers: [current, Number(shown)],
  };
}

/** Runs the search and turns its status into the next step. */
function searchStep(doc: CadDocument, ids: ReadonlySet<string>, tolerance?: number): CommandActionResult {
  const result = findIdenticalGroups(doc, ids, tolerance === undefined ? {} : { tolerance });
  switch (result.status) {
    case 'empty':
      return pickState('FINDBLOCKS: Select at least one visible object on an unlocked layer.');
    case 'unsupported': {
      const keep = doc.entities
        .filter((e) => ids.has(e.id) && !result.unsupportedTypes.includes(e.type))
        .map((e) => e.id);
      const left = doc.entities.filter((e) => ids.has(e.id) && result.unsupportedTypes.includes(e.type)).length;
      const summary = `FINDBLOCKS: Only lines, polylines, arcs, circles, ellipses and points can be compared. Left out: ${left}. Press Enter to search with the rest, or pick other objects.`;
      return {
        ...pickState(summary, keep),
        selection: new Set(keep),
        outcome: { cmd: FINDBLOCKS, summary, tone: 'info', zero: true, scope: 'selection' },
      };
    }
    case 'linked': {
      const summary = 'FINDBLOCKS: Constraints, associative dimensions, hatches or arrays use some of the selected objects. Select other objects, or remove those links first.';
      return {
        nextState: null,
        executed: true,
        outcome: { cmd: FINDBLOCKS, summary, tone: 'warn', zero: true, scope: 'selection' },
        logs: [summary],
      };
    }
    case 'none': {
      const summary = 'FINDBLOCKS: No other exact copies found. Copies must have the same size, layer, colour and linetype, and mirrored copies do not count. Select a single copy only, or enter a larger tolerance.';
      return {
        nextState: toleranceState(result.seedIds, result.tolerance, result.tolerance * 10, true),
        selection: new Set(result.seedIds),
        outcome: { cmd: FINDBLOCKS, summary, tone: 'info', zero: true, scope: 'selection' },
        logs: [summary],
      };
    }
    case 'ok': {
      const highlight = new Set([...result.seedIds, ...result.matches.flatMap((m) => m.entityIds)]);
      const win = boundsOfEntities(doc, highlight);
      return {
        nextState: nameState(result, doc),
        selection: highlight,
        ...(win ? { zoomAction: { window: win, onlyIfClipped: true } } : {}),
      };
    }
  }
}

export function tryStartFindBlocksCommand(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  if (cmd !== FINDBLOCKS) return null;
  if (doc.activeSpace !== 'model') {
    return { nextState: null, logs: ['FINDBLOCKS: Switch to the Model tab to find repeated geometry.'] };
  }
  if (doc.activeTraceId) {
    return { nextState: null, logs: ['FINDBLOCKS: Exit Trace first, then find repeated geometry.'] };
  }
  if (selectedIds.size === 0) return pickState();
  return searchStep(doc, selectedIds);
}

/** Enter with nothing picked in the select step: stay in it and say what to pick. */
export function findBlocksNothingPicked(state: ActiveCommandState): CommandActionResult {
  const note = 'FINDBLOCKS: Select at least one object — one copy of the geometry that repeats.';
  return { nextState: state, logs: [note] };
}

function convertStep(state: ActiveCommandState, doc: CadDocument, rawName: string): CommandActionResult {
  const name = rawName.trim();
  if (!isValidFindBlocksName(name)) {
    return { nextState: state, logs: ['FINDBLOCKS: A block name cannot be empty, start with * or contain < > / \\ " : ; ? * | = `. Type another name.'] };
  }
  if (Object.keys(doc.blocks).some((k) => k.toUpperCase() === name.toUpperCase())) {
    return { nextState: state, logs: [`FINDBLOCKS: Block "${name}" already exists. Type another name.`] };
  }
  const ids = new Set(state.entityIds ?? []);
  const result = findIdenticalGroups(doc, ids, { tolerance: state.numbers?.[0] });
  if (result.status !== 'ok') return searchStep(doc, ids, state.numbers?.[0]);
  const out = convertFindBlocksResult(doc, result, name);
  if (out.insertIds.length === 0) {
    return { nextState: state, logs: [`FINDBLOCKS: Block "${name}" could not be created. Type another name.`] };
  }
  const found = result.matches.length;
  const summary = `FINDBLOCKS: Block "${name}" created — inserts: ${out.insertIds.length} (your selection + copies found: ${found}).`;
  const win = boundsOfEntities(out.doc, out.insertIds);
  return {
    nextState: null,
    executed: true,
    docPatch: () => out.doc,
    pushUndo: true,
    undoLabel: `Find Blocks "${name}" (${out.insertIds.length})`,
    selection: new Set(out.insertIds),
    outcome: { cmd: FINDBLOCKS, summary, tone: 'success', scope: 'selection', changedIds: [...out.insertIds] },
    ...(win ? { zoomAction: { window: win, onlyIfClipped: true } } : {}),
    logs: [summary],
  };
}

export function tryHandleFindBlocksInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  if (state.name !== FINDBLOCKS || (state.mode !== NAME_MODE && state.mode !== TOL_MODE)) return null;
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const ids = new Set(state.entityIds ?? []);

  if (state.mode === TOL_MODE) {
    const value = trimmed === '' ? state.numbers?.[1] : (parseCommandNumber(trimmed) ?? NaN);
    if (value === undefined || !Number.isFinite(value) || value <= 0) {
      return { nextState: state, logs: ['FINDBLOCKS: Type a positive number, for example 0.001.'] };
    }
    return searchStep(doc, ids, value);
  }

  if (upper === 'T' || upper === 'TOLERANCE') {
    const current = state.numbers?.[0] ?? 0;
    return { nextState: toleranceState([...ids], current, current, false) };
  }
  const name = trimmed === '' || upper === 'CONVERT' ? (state.pendingText ?? nextFindBlocksName(doc)) : trimmed;
  return convertStep(state, doc, name);
}
