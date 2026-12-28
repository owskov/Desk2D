// Up/Down on the command line walk back through what was typed before (tastatur-valg-01).
// At the Command prompt they recall earlier commands; inside a command they recall earlier answers
// (points, distances, options), so a coordinate never stands between two commands.
// What the person was typing is kept and comes back when Down passes the newest entry.

export interface RecallEntry {
  readonly text: string;
  /** Typed while a command was waiting for input (an answer, not a command). */
  readonly inCommand: boolean;
}

/** index -1: the person's own text (draft) is shown. index >= 0: items[index] is shown, 0 = newest. */
export interface RecallCursor {
  readonly index: number;
  readonly draft: string;
}

export const RECALL_START: RecallCursor = { index: -1, draft: '' };
const LIMIT = 100;

/** Newest first. The same text typed twice in a row is kept once. */
export function addRecall(list: readonly RecallEntry[], text: string, inCommand: boolean): RecallEntry[] {
  const trimmed = text.trim();
  if (!trimmed) return list as RecallEntry[];
  const same = list.find((e) => e.inCommand === inCommand);
  if (same && same.text === trimmed) return list as RecallEntry[];
  return [{ text: trimmed, inCommand }, ...list].slice(0, LIMIT);
}

export function recallItems(list: readonly RecallEntry[], inCommand: boolean): string[] {
  return list.filter((e) => e.inCommand === inCommand).map((e) => e.text);
}

/** True while the line shows an entry that Up/Down put there and the person has not changed it. */
export function isRecalling(items: readonly string[], cursor: RecallCursor, text: string): boolean {
  return cursor.index >= 0 && items[cursor.index] === text;
}

/**
 * One Up or Down. Returns null when nothing changes (no history, or Down on the person's own text).
 * Text the person edited after a recall counts as their own text again.
 */
export function stepRecall(
  items: readonly string[],
  cursor: RecallCursor,
  text: string,
  direction: 'up' | 'down',
): { cursor: RecallCursor; text: string } | null {
  const own = isRecalling(items, cursor, text) ? cursor : { index: -1, draft: text };
  if (direction === 'up') {
    if (!items.length) return null;
    const index = Math.min(items.length - 1, own.index + 1);
    return { cursor: { index, draft: own.draft }, text: items[index] };
  }
  if (own.index < 0) return null;
  const index = own.index - 1;
  return { cursor: { index, draft: own.draft }, text: index < 0 ? own.draft : items[index] };
}
