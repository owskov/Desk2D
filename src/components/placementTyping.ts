import { COMMAND_CATALOG, resolveCommandName } from '@core/commands';
import type { ActiveCommandState } from '../engine/commandRunner';
import type { LogEntry } from './commandHistory';

export interface PlacementKey {
  letter: string;
  before: ActiveCommandState;
  logs: LogEntry[];
}

export interface PlacementTyping {
  after: ActiveCommandState;
  keys: PlacementKey[];
  shown: string;
  inCli: boolean;
  at: number;
}

// Keep only suffixes that can still start a word. Repeated rotations must not
// retain an unbounded list of command snapshots.
const words = ['FROM', 'FLIP', ...COMMAND_CATALOG.flatMap(c => [c.name, ...c.aliases])].map(w => w.toUpperCase());
export function placementPrefix(letters: string, next: string, aliases?: Record<string, string>): string {
  for (let i = 0; i < letters.length; i++) {
    const suffix = letters.slice(i);
    const start = suffix + next.toUpperCase();
    if (words.some(w => w.startsWith(start)) || (aliases && Object.keys(aliases).some(w => w.startsWith(start)))) return suffix;
  }
  return '';
}

// The editor may already show some instant keys. Test the actual text on its
// own first (e.g. R then O means rotate, then OFFSET). Only consume the
// shortest suffix needed to make a complete, accepted word.
export function placementInput(pending: PlacementTyping, input: string, accepts: (word: string) => boolean) {
  const { keys, shown } = pending;
  if (!input.toUpperCase().startsWith(shown)) return { text: input, undo: [] };
  const text = input.slice(shown.length);
  if (!/^[a-z][a-z0-9_]*$/i.test(text) || accepts(text.toUpperCase())) return { text, undo: [] };
  let word = text.toUpperCase();
  for (let i = keys.length - 1; i >= 0; i--) {
    word = keys[i].letter + word;
    if (accepts(word)) return { text: word, undo: keys.slice(i) };
  }
  // Report the rejected draft as displayed, keeping the instant key's effect.
  return { text: input, undo: [] };
}

export function isPlacementWord(state: ActiveCommandState, word: string, aliases?: Record<string, string>) {
  if (state.placeStamp) return ['R', 'R90', 'ROTATE', 'BACK', 'CANCEL', 'DONE', 'L', 'LEADER', 'U'].includes(word);
  return ['FROM', 'M2P', 'MTP', 'F', 'FLIP', 'A', 'ANGLE', 'S', 'SCALE', 'DONE', 'D', 'U', 'R', 'R90', 'R270', 'ROTATE'].includes(word) ||
    (state.blockValues && ['ASK', 'ASKON', 'ASKOFF'].includes(word)) ||
    !!resolveCommandName(word, aliases);
}
