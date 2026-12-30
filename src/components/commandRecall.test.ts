import { describe, expect, it } from 'vitest';
import { addRecall, isRecalling, recallItems, RECALL_START, stepRecall, type RecallCursor, type RecallEntry } from './commandRecall';

function typed(entries: Array<[string, boolean]>): RecallEntry[] {
  return entries.reduce<RecallEntry[]>((list, [text, inCommand]) => addRecall(list, text, inCommand), []);
}

function walk(items: string[], start: string, keys: Array<'up' | 'down'>): string[] {
  let cursor: RecallCursor = RECALL_START;
  let text = start;
  const shown: string[] = [];
  for (const key of keys) {
    const next = stepRecall(items, cursor, text, key);
    if (next) ({ cursor, text } = next);
    shown.push(text);
  }
  return shown;
}

describe('command line recall (tastatur-valg-01)', () => {
  const session = typed([
    ['LINE', false], ['0,0', true], ['50,0', true],
    ['CIRCLE', false], ['100,0', true], ['10', true],
    ['RECTANG', false], ['200,0', true], ['250,50', true],
  ]);

  it('walks every earlier command, not only the newest, and stops at the oldest', () => {
    expect(walk(recallItems(session, false), '', ['up', 'up', 'up', 'up'])).toEqual(['RECTANG', 'CIRCLE', 'LINE', 'LINE']);
  });

  it('brings the half-typed text back when Down passes the newest entry', () => {
    expect(walk(recallItems(session, false), 'qqz', ['up', 'up', 'down', 'down', 'down'])).toEqual(['RECTANG', 'CIRCLE', 'RECTANG', 'qqz', 'qqz']);
  });

  it('recalls answers inside a command and commands at the prompt', () => {
    expect(recallItems(session, true).slice(0, 3)).toEqual(['250,50', '200,0', '10']);
    expect(recallItems(session, false)).toEqual(['RECTANG', 'CIRCLE', 'LINE']);
  });

  it('keeps one copy of a command typed twice in a row', () => {
    expect(recallItems(typed([['LINE', false], ['LINE', false], ['CIRCLE', false], ['LINE', false]]), false)).toEqual(['LINE', 'CIRCLE', 'LINE']);
  });

  it('treats an edited recalled line as the person own text', () => {
    const items = recallItems(session, false);
    const first = stepRecall(items, RECALL_START, '', 'up')!;
    expect(isRecalling(items, first.cursor, 'RECTANGX')).toBe(false);
    const next = stepRecall(items, first.cursor, 'RECTANGX', 'up')!;
    expect(next.text).toBe('RECTANG');
    expect(stepRecall(items, next.cursor, next.text, 'down')!.text).toBe('RECTANGX');
  });

  it('does nothing without history, and Down on own text keeps it', () => {
    expect(stepRecall([], RECALL_START, 'abc', 'up')).toBeNull();
    expect(stepRecall(['LINE'], RECALL_START, 'abc', 'down')).toBeNull();
  });
});
