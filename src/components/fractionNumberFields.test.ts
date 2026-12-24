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
