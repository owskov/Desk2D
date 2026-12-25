// broek-indtastning-01: number fields in Properties and dialogs follow the active drawing's units. In an inch or
// foot drawing 6-3/4, 6 3/4 and 3/4 are lengths; in a millimetre drawing the fields stay as they were.
import { afterEach, describe, expect, it } from 'vitest';
import { setActiveInputUnits } from '@core/index';
import { commitNumberDraft, isNumberishDraft, isPartialNumberDraft, parseNumberDraft, simulateNumberTyping } from './numberInputModel';

afterEach(() => setActiveInputUnits(null));

describe('number fields in an inch drawing', () => {
  it('read fractions and mixed numbers, also negative', () => {
    setActiveInputUnits('in');
    expect(parseNumberDraft('6-3/4')).toBe(6.75);
    expect(parseNumberDraft('6 3/4')).toBe(6.75);
    expect(parseNumberDraft('3/4')).toBe(0.75);
    expect(parseNumberDraft('27/4')).toBe(6.75);
    expect(parseNumberDraft('-6-3/4')).toBe(-6.75);
    expect(parseNumberDraft('−6-3/4')).toBe(-6.75);
    expect(parseNumberDraft(' 100-3/4 ')).toBe(100.75);
  });

  it('accept the fraction while it is typed, key by key', () => {
    setActiveInputUnits('in');
    expect(simulateNumberTyping('6-3/4').value).toBe(6.75);
    expect(simulateNumberTyping('6-3/4').draft).toBe('6-3/4');
    expect(simulateNumberTyping('6 3/4').value).toBe(6.75);
    for (const d of ['6-', '6-3', '6-3/', '6 ', '6 3/', '3/', '-6-']) expect(isPartialNumberDraft(d)).toBe(true);
    expect(isNumberishDraft('6-3/4')).toBe(true);
  });

  it('never turn unfinished or meaningless fractions into a number', () => {
    setActiveInputUnits('in');
    for (const d of ['6-3', '6-3/', '6-5/4', '6 5/4', '3/0', '6.5-3/4', '1/2/3']) {
      expect(parseNumberDraft(d)).toBeNull();
      expect(commitNumberDraft(d)).toBeNull();
    }
  });

  it('keep decimal commas, points and thousands', () => {
    setActiveInputUnits('in');
    expect(parseNumberDraft('12,5')).toBe(12.5);
    expect(parseNumberDraft('6.75')).toBe(6.75);
    expect(parseNumberDraft('1.250,5')).toBe(1250.5);
    expect(parseNumberDraft('1 250')).toBe(1250);
  });
});

describe('number fields in a millimetre drawing', () => {
  it('give no number for a fraction: the text stays as typed and the field is marked, never a changed value', () => {
    setActiveInputUnits('mm');
    expect(parseNumberDraft('6-3/4')).toBeNull();
    expect(parseNumberDraft('100-3/4')).toBeNull();
    expect(parseNumberDraft('3/4')).toBeNull();
    expect(commitNumberDraft('100-3/4')).toBeNull();
    expect(isPartialNumberDraft('6-')).toBe(false);
    // Kept visible (and marked as not a number) instead of the slash being dropped and 100-34 left behind.
    expect(isNumberishDraft('100-3/4')).toBe(true);
    expect(parseNumberDraft('12,5')).toBe(12.5);
  });
});

// vinkel-broek-og-valg-01: a degree field (Rotation °, Fill Angle, Hatch angle …) never reads 45-1/2 as 45.5. As in
// beta.38 and in millimetre fields the text is not a number there, so the field keeps its value.
describe('angle fields', () => {
  it.each(['in', 'ft', 'mm'] as const)('give no number for 45-1/2, 45 1/2 or 1/2 in %s drawings', (units) => {
    setActiveInputUnits(units);
    for (const d of ['45-1/2', '45 1/2', '1/2']) {
      expect(parseNumberDraft(d, true)).toBeNull();
      expect(commitNumberDraft(d, true)).toBeNull();
    }
    expect(isPartialNumberDraft('45-', true)).toBe(false);
    // The text stays visible and the field is marked as not a number (NumberInput keeps numberish text).
    expect(isNumberishDraft('45-1/2')).toBe(true);
  });

  it('take plain degrees and decimal commas as before', () => {
    setActiveInputUnits('in');
    expect(parseNumberDraft('44.5', true)).toBe(44.5);
    expect(parseNumberDraft('44,5', true)).toBe(44.5);
    expect(parseNumberDraft('-90', true)).toBe(-90);
    // A length field in the same inch drawing still reads the fraction.
    expect(parseNumberDraft('45-1/2')).toBe(45.5);
  });
});
