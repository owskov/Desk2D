/**
 * script-svar-01: the parts the script dash commands share (scriptDashCommands.ts): a prompt that waits for one
 * answer, the keywords and numbers it takes, and the refusals the run stops at.
 */
import type { Point2D } from '@geom/index';
import { parseCadInput, parseCommandNumber, type CadDocument } from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export type Data = Record<string, unknown>;
export type Res = CommandActionResult;

/** The prompt that waits, with the answers so far. `required`: Enter is not an answer here. */
export interface ScriptDashPayload {
  key: string;
  required: boolean;
  data: Data;
  /** The answer is the rest of the script line, spaces included (a paper size, a device, a text line). */
  line?: boolean;
}

/** One script dash command: its first prompt, the answers, and (for -BLOCK …) the objects after "Select objects". */
export interface ScriptDashHandler {
  start(name: string, doc: CadDocument, selection: ReadonlySet<string>): Res;
  input(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res;
  picked?(name: string, data: Data, doc: CadDocument): Res;
}

/** Prompts whose answer is the whole rest of the line, as in AutoCAD (names with spaces, the MText lines). */
const LINE_ANSWERS = new Set(['-PLOT:device', '-PLOT:paper', '-PLOT:pageSetup', '-PLOT:styleTable', '-PLOT:file', '-PLOT:shade', '-STYLE:font', '-MTEXT:text']);

export const ask = (name: string, key: string, prompt: string, data: Data, def?: string): ActiveCommandState => ({
  name,
  step: 0,
  prompt: `${name} ${prompt}${def === undefined ? ':' : ` <${def}>:`}`,
  options: [],
  points: [],
  scriptDash: { key, required: def === undefined, data, ...(LINE_ANSWERS.has(`${name}:${key}`) ? { line: true } : {}) },
});

export const askRes = (...a: Parameters<typeof ask>): Res => ({ nextState: ask(...a) });

/** The question a state asks, without the command word ("Enter block name or [?]"). */
export function questionOf(state: ActiveCommandState): string {
  return state.prompt.replace(/^\S+\s+/, '').replace(/:\s*$/, '');
}

/** The English refusal the script stops at (scriptRunner stops at "Invalid input"). */
export function invalidAnswer(state: ActiveCommandState, input: string): Res {
  return { nextState: state, logs: [`Invalid input "${input.trim()}" for ${state.name}: ${questionOf(state)}`] };
}

/** A refusal with its reason (scriptAnswerText.ts translates the reasons). */
export const refuse = (state: ActiveCommandState, input: string, reason: string): Res => ({
  nextState: state,
  logs: [`Invalid input "${input.trim()}" for ${state.name}: ${reason}`],
});

/** "Block "X" is not in this drawing." for a name the drawing does not have. */
export const notInDrawing = (state: ActiveCommandState, kind: 'Block' | 'View' | 'Text style' | 'Dimension style' | 'Group', name: string): Res =>
  refuse(state, name, `${kind} "${name}" is not in this drawing.`);

export const unavailable = (state: ActiveCommandState, input: string): Res => refuse(state, input, `Desk2D has no "${input.trim()}" option here.`);

export const word = (raw: string): string => raw.trim().toUpperCase();
export const isEnter = (raw: string): boolean => raw.trim() === '';

/** A keyword the way AutoCAD takes it: the whole word or its capital letters (LAyers → LA, LAYERS). */
export function keyword(raw: string, words: readonly string[]): string | null {
  const w = word(raw);
  if (!w) return null;
  for (const full of words) {
    const short = full.replace(/[a-z]/g, '').replace(/\s/g, '');
    if (w === full.toUpperCase() || w === short) return full;
  }
  for (const full of words) if (full.toUpperCase().startsWith(w) && w.length >= full.replace(/[a-z\s]/g, '').length) return full;
  return null;
}

export const yesNo = (raw: string, def: boolean): boolean | null => {
  if (isEnter(raw)) return def;
  const w = word(raw);
  if (w === 'Y' || w === 'YES') return true;
  if (w === 'N' || w === 'NO') return false;
  return null;
};

export const numberOf = (raw: string, isAngle = false): number | null => parseCommandNumber(raw, isAngle);

export function pointOf(raw: string, doc: CadDocument, base?: Point2D | null): Point2D | null {
  const p = parseCadInput(raw, base ?? null, null, doc.ucs);
  return p.kind === 'point' ? p.point : null;
}

export const fmt = (n: number): string => String(Number(n.toFixed(6)));

/** A name Desk2D can keep for a block, view or style. */
export const validName = (name: string): boolean => /^[^<>/\\":;?*|,=`]+$/.test(name);

/** AutoCAD wildcards in a name list ("*", "A*,B?") as one test. */
export function nameMatcher(list: string): (name: string) => boolean {
  const parts = list.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return () => true;
  const res = parts.map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
  return (name) => res.some((r) => r.test(name));
}

/** "Select objects" for -BLOCK, -WBLOCK and -GROUP: the generic selection step, then back with the objects. */
export const selectStep = (name: string, data: Data, key: string): Res => ({
  nextState: {
    name,
    step: -1,
    mode: 'SELECT',
    prompt: `${name} Select objects:`,
    options: [{ label: 'Done', keyword: 'DONE' }],
    points: [],
    entityIds: [],
    scriptDashAfterSelect: { key, data },
  },
});
