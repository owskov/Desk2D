import { describe, expect, it } from 'vitest';
import {
  isTrimmedUndoStack,
  markTrimmedUndoStack,
  MAX_UNDO_STEPS,
  MIN_UNDO_STEPS,
  undoExhaustedLine,
  undoStepsToKeep,
  undoTrimmedLine,
} from './undoBudget';
import { commandHistoryLine } from './commandDisplay';
import { APP_LANGUAGES, loadAppLanguage } from './i18n';

/** A history where every step adds one object to a drawing of `base` objects (like drawing one line per step). */
function history(base: number, steps: number) {
  const shared = Array.from({ length: base }, (_, i) => ({ id: i }));
  const out: { entities: unknown[] }[] = [];
  let entities: unknown[] = shared;
  for (let s = 0; s < steps; s++) {
    entities = [...entities, { id: `n${s}` }];
    out.push({ entities });
  }
  return out;
}

describe('undoBudget (fortryd-graense, skabelon-indgange-01)', () => {
  it('keeps every step up to 80, whatever the drawing', () => {
    expect(undoStepsToKeep(history(31_000, 80))).toBe(80);
    expect(undoStepsToKeep(history(10, 40))).toBe(40);
  });

  it('keeps more than 80 steps in a small drawing, up to the ceiling', () => {
    expect(undoStepsToKeep(history(130, 300))).toBe(300);
    expect(undoStepsToKeep(history(130, MAX_UNDO_STEPS + 50))).toBe(MAX_UNDO_STEPS);
  });

  it('keeps exactly 80 steps on the 31,000-object drawing, as before (no more memory)', () => {
    expect(undoStepsToKeep(history(31_000, 120))).toBe(MIN_UNDO_STEPS);
  });

  it('follows the size of the drawing in between', () => {
    const mid = undoStepsToKeep(history(5_000, 600));
    expect(mid).toBeGreaterThan(MIN_UNDO_STEPS);
    expect(mid).toBeLessThan(600);
  });

  it('counts a step that changes every object as heavier, but never keeps fewer than 80', () => {
    const steps: { entities: unknown[] }[] = [];
    for (let s = 0; s < 150; s++) steps.push({ entities: Array.from({ length: 20_000 }, (_, i) => ({ s, i })) });
    expect(undoStepsToKeep(steps)).toBe(MIN_UNDO_STEPS);
  });

  it('remembers which stacks lost steps', () => {
    const a: unknown[] = [];
    expect(isTrimmedUndoStack(a)).toBe(false);
    markTrimmedUndoStack(a);
    expect(isTrimmedUndoStack(a)).toBe(true);
  });

  it('says it in every language', async () => {
    for (const { code } of APP_LANGUAGES) {
      await loadAppLanguage(code);
      for (const line of [undoTrimmedLine(80), undoExhaustedLine(80)]) {
        const shown = commandHistoryLine(line, code);
        expect(shown).toContain('80');
        if (code !== 'en') expect(shown).not.toBe(line);
      }
    }
  });
});
