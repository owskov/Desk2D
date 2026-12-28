import { describe, expect, it } from 'vitest';
import { createPlaceBlockCommandState } from '../engine/commandRunner';
import { isPlacementWord, placementInput, placementPrefix } from './placementTyping';

const block = createPlaceBlockCommandState('Marker');
function submit(letters: string, text: string, aliases?: Record<string, string>) {
  const keys = [...letters].map((letter, i) => ({
    letter, before: block, logs: [{ id: i, raw: letter }],
  }));
  const shown = placementPrefix(letters, text[0], aliases);
  const pending = { keys, shown, after: block, at: 0, inCli: true };
  const result = placementInput(pending, shown + text, word => isPlacementWord(block, word, aliases));
  return [result.text, result.undo.flatMap(k => k.logs.map(l => l.id))];
}

describe('instant keys during placement', () => {
  it('consumes only the keys belonging to a word, even between identical rotations', () => {
    expect(placementPrefix('RFR', 'o')).toBe('FR');
    expect(submit('RFR', 'om')).toEqual(['FROM', [1, 2]]);
    expect(submit('FFR', 'Om')).toEqual(['FROM', [1, 2]]);
    expect(submit('RR', 'otate')).toEqual(['ROTATE', [1]]);
    expect(submit('RF', 'illet')).toEqual(['FILLET', [1]]);
    expect(submit('F', 'lip')).toEqual(['FLIP', [0]]);
  });

  it('preserves a standalone command, option or alias even when the combination also works', () => {
    expect(submit('R', 'o')).toEqual(['o', []]);
    expect(submit('R', 'LINE')).toEqual(['LINE', []]);
    expect(submit('FR', 'om', { OM: 'LINE' })).toEqual(['om', []]);
    expect(submit('R', 'ANGLE', { RANGLE: 'LINE' })).toEqual(['ANGLE', []]);
    expect(submit('F', 'M2P')).toEqual(['M2P', []]);
  });

  it('leaves points and rejected text untouched and accepts complete custom aliases', () => {
    for (const text of ['200,0', '@15,-3', '-4,8', 'zzzz', 'otat']) {
      expect(submit('FR', text)).toEqual([text, []]);
    }
    expect(submit('RF', 'qxyz', { FQXYZ: 'LINE' })).toEqual(['FQXYZ', [1]]);
    expect(placementPrefix('R'.repeat(100), '')).toBe('R');
  });
});
