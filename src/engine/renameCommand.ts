/**
 * RENAME (Insert › Rename, Core): give a block, layer, text style or dimension style a new name. Every reference
 * follows in one Undo step (see `renameNamedObject`).
 *
 * Steps: what to rename [Block/Layer/Text style/Dimension style] → old name (chips list the names; Enter takes the
 * suggestion) → new name. With one block insert selected, RENAME starts at the old name of that block. Names may hold
 * spaces, so the name steps are free text. English text here is translated for display in `commandDisplay.ts`
 * (renameText).
 */

import {
  findTableName,
  renameNamedObject,
  tableNamesOf,
  type CadDocument,
  type NamedTableKind,
  type RenameResult,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const RENAME = 'RENAME';
export const RENAME_KIND_MODE = 'RENAME_KIND';
export const RENAME_OLD_MODE = 'RENAME_OLD';
export const RENAME_NEW_MODE = 'RENAME_NEW';

const KINDS: readonly NamedTableKind[] = ['block', 'layer', 'textstyle', 'dimstyle'];
const KIND_WORD: Record<NamedTableKind, string> = { block: 'block', layer: 'layer', textstyle: 'text style', dimstyle: 'dimension style' };
const KIND_KEYWORDS: Record<NamedTableKind, readonly string[]> = {
  block: ['B', 'BLOCK'],
  layer: ['L', 'LA', 'LAYER'],
  textstyle: ['T', 'S', 'STYLE', 'TEXTSTYLE'],
  dimstyle: ['D', 'DIMSTYLE'],
};
const MAX_CHIPS = 6;

// Whole prompts per kind, so every prompt can be found and translated as written.
const OLD_PROMPT: Record<NamedTableKind, (name: string) => string> = {
  block: (n) => `RENAME: Old block name <${n}>:`,
  layer: (n) => `RENAME: Old layer name <${n}>:`,
  textstyle: (n) => `RENAME: Old text style name <${n}>:`,
  dimstyle: (n) => `RENAME: Old dimension style name <${n}>:`,
};
const NEW_PROMPT: Record<NamedTableKind, (name: string) => string> = {
  block: (n) => `RENAME: New name for block "${n}":`,
  layer: (n) => `RENAME: New name for layer "${n}":`,
  textstyle: (n) => `RENAME: New name for text style "${n}":`,
  dimstyle: (n) => `RENAME: New name for dimension style "${n}":`,
};

const KIND_PROMPT = 'RENAME: Rename [Block/Layer/Text style/Dimension style] <Block>:';
const KIND_HELP = 'RENAME: Type B (Block), L (Layer), T (Text style) or D (Dimension style).';

/** The kind rides along as its index in `numbers[0]`; the suggested or chosen old name in `pendingText`. */
function kindOf(state: ActiveCommandState): NamedTableKind {
  return KINDS[state.numbers?.[0] ?? 0] ?? 'block';
}

function kindState(): ActiveCommandState {
  return {
    name: RENAME,
    step: 0,
    mode: RENAME_KIND_MODE,
    prompt: KIND_PROMPT,
    options: [
      { label: 'Block', keyword: 'B' },
      { label: 'Layer', keyword: 'L' },
      { label: 'Text Style', keyword: 'T' },
      { label: 'Dim Style', keyword: 'D' },
    ],
    points: [],
  };
}

/** The old-name step. `suggested` is what Enter takes; the chips list the first names of the drawing. */
function oldNameState(doc: CadDocument, kind: NamedTableKind, suggested?: string): CommandActionResult {
  const names = tableNamesOf(doc, kind);
  if (names.length === 0) {
    return { nextState: null, executed: true, logs: [kind === 'block' ? 'RENAME: The drawing has no named blocks yet.' : 'RENAME: The drawing has no text styles yet.'] };
  }
  const def = suggested && names.includes(suggested) ? suggested : names[0];
  const chips = [def, ...names.filter((n) => n !== def)].slice(0, MAX_CHIPS);
  return {
    nextState: {
      name: RENAME,
      step: 1,
      mode: RENAME_OLD_MODE,
      prompt: OLD_PROMPT[kind](def),
      options: chips.map((n) => ({ label: n, keyword: n })),
      points: [],
      numbers: [KINDS.indexOf(kind)],
      pendingText: def,
    },
    expectText: true,
  };
}

function newNameState(kind: NamedTableKind, from: string): ActiveCommandState {
  return {
    name: RENAME,
    step: 2,
    mode: RENAME_NEW_MODE,
    prompt: NEW_PROMPT[kind](from),
    options: [],
    points: [],
    numbers: [KINDS.indexOf(kind)],
    pendingText: from,
  };
}

function refusal(res: Extract<RenameResult, { ok: false }>, kind: NamedTableKind): string {
  switch (res.reason) {
    case 'missing':
      return `RENAME: No ${KIND_WORD[kind]} named "${res.from ?? ''}". Type a name from the list.`;
    case 'invalid':
      return 'RENAME: A name cannot be empty, start with * or contain < > / \\ " : ; ? * | , = or `. Type another name.';
    case 'taken':
      return `RENAME: The name "${res.to ?? ''}" is already used by "${res.existing ?? ''}". Type another name.`;
    case 'protected':
      return `RENAME: "${res.from ?? ''}" keeps its name. Choose another ${KIND_WORD[kind]}.`;
    case 'unchanged':
      return 'RENAME: That is the current name. Type a new name, or press Esc.';
  }
}

export function tryStartRenameCommand(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  if (cmd !== RENAME) return null;
  // Noun-first: one or more copies of a single block are selected → rename that block.
  if (selectedIds.size > 0) {
    const picked = doc.entities.filter((e) => selectedIds.has(e.id));
    const blocks = new Set(picked.map((e) => (e.type === 'insert' ? e.blockName : '')));
    const only = blocks.size === 1 ? [...blocks][0] : '';
    if (only && !only.startsWith('*') && doc.blocks[only]) return { ...oldNameState(doc, 'block', only) };
  }
  return { nextState: kindState(), logs: [] };
}

/** True in the name steps, where a space is part of the name ("Dør 90"). */
export function isRenameTextStep(state: ActiveCommandState | null): boolean {
  return Boolean(state && state.name === RENAME && (state.mode === RENAME_OLD_MODE || state.mode === RENAME_NEW_MODE));
}

export function tryHandleRenameInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult | null {
  if (state.name !== RENAME) return null;
  const typed = rawInput.trim();
  if (state.mode === RENAME_KIND_MODE) {
    const up = typed.toUpperCase();
    const kind = up === '' ? 'block' : KINDS.find((k) => KIND_KEYWORDS[k].includes(up));
    if (!kind) return { nextState: state, logs: [KIND_HELP] };
    return oldNameState(doc, kind);
  }
  const kind = kindOf(state);
  if (state.mode === RENAME_OLD_MODE) {
    const want = typed === '' ? state.pendingText ?? '' : typed;
    const from = findTableName(tableNamesOf(doc, kind), want);
    if (!from) return { nextState: state, logs: [`RENAME: No ${KIND_WORD[kind]} named "${want}". Type a name from the list.`], expectText: true };
    return { nextState: newNameState(kind, from), expectText: true };
  }
  if (state.mode === RENAME_NEW_MODE) {
    const from = state.pendingText ?? '';
    const res = renameNamedObject(doc, kind, from, typed);
    if (!res.ok) {
      // A vanished old name ends the command; any other refusal asks again.
      if (res.reason === 'missing') return { nextState: null, executed: true, logs: [refusal(res, kind)] };
      return { nextState: state, logs: [refusal(res, kind)], expectText: true };
    }
    return {
      nextState: null,
      executed: true,
      docPatch: (d) => {
        const again = renameNamedObject(d, kind, from, typed);
        return again.ok ? again.doc : d;
      },
      pushUndo: true,
      logs: [`RENAME: Renamed ${KIND_WORD[kind]} "${res.from}" to "${res.to}".`],
    };
  }
  return null;
}
