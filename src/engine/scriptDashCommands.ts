/**
 * script-svar-01: the dash commands people write in .scr scripts, with their answers on the same line or on the lines
 * after, in the order AutoCAD LT's console asks for them (measured with accoreconsole, see the facit in the report).
 *
 * Only a typed script uses these prompts: the command line, the Ribbon and LISP keep their dialogs, and the commands
 * without a dash keep opening their windows. Each command builds its result with the same code as its dialog
 * (PLACEBLOCK for -INSERT, the Plot dialog's PDF writer for -PLOT …), so a script and the dialog give the same drawing.
 *
 * A prompt without a default needs an answer: an empty line, the end of the script or a new command there stops the
 * run with the line, the command and the question (scriptRunner).
 */
import { purgeDocument, type CadDocument } from '@core/index';
import { purgeRemovedText } from '@core/commandDisplay';
import type { ActiveCommandState } from './commandRunner';
import { askRes, invalidAnswer, isEnter, keyword, nameMatcher, word, yesNo, type Data, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';
import { SCRIPT_DASH_BLOCK, SCRIPT_DASH_INSERT, SCRIPT_DASH_WBLOCK } from './scriptDashBlocks';
import { SCRIPT_DASH_GROUP } from './scriptDashGroup';
import { SCRIPT_DASH_PLOT } from './scriptDashPlot';
import { SCRIPT_DASH_DIMSTYLE, SCRIPT_DASH_UNITS, SCRIPT_DASH_VIEW } from './scriptDashSettings';
import { SCRIPT_DASH_MTEXT, SCRIPT_DASH_STYLE } from './scriptDashText';

export { questionOf } from './scriptDashPrompts';

// ---------------------------------------------------------------- -PURGE

const PURGE_TYPES = ['Blocks', 'DEtailviewstyles', 'Dimstyles', 'Groups', 'LAyers', 'LTypes', 'MAterials', 'MUltileaderstyles', 'Plotstyles', 'SHapes', 'textSTyles', 'Mlinestyles', 'SEctionviewstyles', 'Tablestyles', 'Visualstyles', 'Regapps', 'Zero-length geometry', 'Empty text objects', 'Orphaned data', 'All'];

function purgeInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  if (sd.key === 'type') {
    const w = word(raw);
    const t = w === 'Z' ? 'Zero-length geometry' : w === 'E' ? 'Empty text objects' : w === 'O' ? 'Orphaned data' : keyword(raw, PURGE_TYPES);
    if (!t) return invalidAnswer(state, raw);
    // Zero-length geometry, empty texts and orphaned data are purged at once in AutoCAD, without more questions.
    if (t === 'Zero-length geometry' || t === 'Empty text objects' || t === 'Orphaned data') {
      return { nextState: null, logs: ['-PURGE: Desk2D keeps no zero-length geometry, empty texts or orphaned data to purge.'] };
    }
    return askRes(name, 'names', 'Enter name(s) to purge', { type: t }, '*');
  }
  if (sd.key === 'names') {
    return askRes(name, 'verify', 'Verify each name to be purged? [Yes/No]', { ...sd.data, names: isEnter(raw) ? '*' : raw.trim() }, 'Y');
  }
  const type = sd.data.type as string;
  const matches = nameMatcher(String(sd.data.names ?? '*'));
  const all = purgeDocument(doc);
  const layers = type === 'All' || type === 'LAyers' ? all.removedLayers.filter(matches) : [];
  const blocks = type === 'All' || type === 'Blocks' ? all.removedBlocks.filter(matches) : [];
  if (sd.key === 'verify') {
    const verify = yesNo(raw, true);
    if (verify === null) return invalidAnswer(state, raw);
    if (verify && layers.length + blocks.length > 0) {
      const queue = [...blocks.map((b) => `B:${b}`), ...layers.map((l) => `L:${l}`)];
      return nextPurgeQuestion(name, { ...sd.data, queue, keep: [] as string[] });
    }
    if (type !== 'All' && type !== 'LAyers' && type !== 'Blocks') {
      return { nextState: null, logs: ['-PURGE: Desk2D purges only unused layers and blocks. Nothing else was purged.'] };
    }
    return purgeNow(layers, blocks, doc);
  }
  // One question per name ("Purge block "X"? <N>"), as with Verify = Yes.
  const yes = yesNo(raw, false);
  if (yes === null) return invalidAnswer(state, raw);
  const queue = [...(sd.data.queue as string[])];
  const current = queue.shift()!;
  const chosen = [...((sd.data.chosen as string[] | undefined) ?? []), ...(yes ? [current] : [])];
  if (queue.length > 0) return nextPurgeQuestion(name, { ...sd.data, queue, chosen });
  return purgeNow(
    chosen.filter((c) => c.startsWith('L:')).map((c) => c.slice(2)),
    chosen.filter((c) => c.startsWith('B:')).map((c) => c.slice(2)),
    doc,
  );
}

function nextPurgeQuestion(name: string, data: Data): Res {
  const next = (data.queue as string[])[0];
  const what = next.startsWith('B:') ? 'block' : 'layer';
  return askRes(name, 'each', `Purge ${what} "${next.slice(2)}"? [Yes/No]`, data, 'N');
}

/** The same purge as PURGE, limited to the names the script chose. */
function purgeNow(layers: string[], blocks: string[], doc: CadDocument): Res {
  const res = purgeDocument(doc, { layers: new Set(layers), blocks: new Set(blocks) });
  const total = res.removedLayers.length + res.removedBlocks.length;
  return {
    nextState: null,
    docPatch: total > 0 ? () => res.doc : undefined,
    pushUndo: total > 0,
    undoLabel: total > 0 ? `Purge (${total} unused)` : undefined,
    logs: [`PURGE: ${purgeRemovedText(res.removedLayers.length, res.removedBlocks.length)}`],
  };
}

const SCRIPT_DASH_PURGE: ScriptDashHandler = {
  start: (name) => askRes(name, 'type', 'Enter type of unused objects to purge [Blocks/Dimstyles/Groups/LAyers/LTypes/textSTyles/Zero-length geometry/Empty text objects/All]', {}),
  input: purgeInput,
};

// ---------------------------------------------------------------- dispatch

const HANDLERS: Readonly<Record<string, ScriptDashHandler>> = {
  '-PURGE': SCRIPT_DASH_PURGE,
  '-GROUP': SCRIPT_DASH_GROUP,
  '-INSERT': SCRIPT_DASH_INSERT,
  '-PLOT': SCRIPT_DASH_PLOT,
  '-MTEXT': SCRIPT_DASH_MTEXT,
  '-BLOCK': SCRIPT_DASH_BLOCK,
  '-WBLOCK': SCRIPT_DASH_WBLOCK,
  '-VIEW': SCRIPT_DASH_VIEW,
  '-STYLE': SCRIPT_DASH_STYLE,
  '-DIMSTYLE': SCRIPT_DASH_DIMSTYLE,
  '-UNITS': SCRIPT_DASH_UNITS,
};

/** The dash words a script answers here (with `_`, `.` or `'` in front as well). */
export const SCRIPT_DASH_COMMANDS: ReadonlySet<string> = new Set(Object.keys(HANDLERS));

/** The script dash command a word starts ("_-insert" → "-INSERT"), or null. */
export function scriptDashCommand(word: string): string | null {
  const w = word.trim().toUpperCase().replace(/^'?[_.]*/, '');
  return SCRIPT_DASH_COMMANDS.has(w) ? w : null;
}

export function startScriptDashCommand(name: string, doc: CadDocument, selection: ReadonlySet<string>): Res {
  return HANDLERS[name]?.start(name, doc, selection) ?? { nextState: null };
}

/** The answer to the prompt that waits. Null when the state is not one of these prompts. */
export function handleScriptDashInput(state: ActiveCommandState, raw: string, doc: CadDocument): Res | null {
  const sd = state.scriptDash;
  const handler = sd ? HANDLERS[state.name] : undefined;
  if (!sd || !handler) return null;
  if (sd.required && isEnter(raw)) return invalidAnswer(state, raw);
  return handler.input(state, sd, raw, doc);
}

/** The selection step ended (Enter): go on with the objects. */
export function scriptDashObjectsPicked(state: ActiveCommandState, doc: CadDocument, chosen: ReadonlySet<string>): Res {
  const after = state.scriptDashAfterSelect!;
  const ids = doc.entities.filter((e) => chosen.has(e.id)).map((e) => e.id);
  if (ids.length === 0) return { nextState: null, logs: [`Invalid input "" for ${state.name}: Select objects (no objects were selected).`] };
  const picked = HANDLERS[state.name]?.picked;
  return picked ? picked(state.name, { ...after.data, picked: ids }, doc) : { nextState: null };
}
