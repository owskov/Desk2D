import { describe, expect, it } from 'vitest';
import {
  acceptNumberKeystroke,
  commitNumberDraft,
  isPartialNumberDraft,
  formatNumberForInput,
  normalizeNumberDraft,
  parseNumberDraft,
  simulateNumberTyping,
  stepNumber,
} from './numberInputModel';

/**
 * Model of the old controlled `<input type="number" value={n} onChange={(e) => set(Number(e.target.value) || 0)}>`.
 * Browsers report an unfinished number ("-", "0.") as "", the state becomes 0 and React writes "0" back.
 */
function legacyTyping(text: string): { shown: string; value: number } {
  let shown = '';
  let value = 0;
  for (const ch of text) {
    const typed = shown + ch;
    const reported = /^-?(\d+\.?\d*|\.\d+)$/.test(typed) && !typed.endsWith('.') ? typed : '';
    value = Number(reported) || 0;
    shown = reported === '' && value === 0 ? '0' : typed;
  }
  return { shown, value };
}

describe('NumberInput model (RAPPORT 2.8: minus and decimal point were lost)', () => {
  it('reproduces the old bug: "-88" became 088 and "0.1" became 01', () => {
    expect(legacyTyping('-88')).toEqual({ shown: '088', value: 88 });
    expect(legacyTyping('0.1')).toEqual({ shown: '01', value: 1 });
    expect(legacyTyping('-12.5')).toEqual({ shown: '05', value: 5 });
  });

  it('keeps negative numbers while typing', () => {
    expect(simulateNumberTyping('-88')).toEqual({ draft: '-88', value: -88 });
    expect(simulateNumberTyping('-12.5')).toEqual({ draft: '-12.5', value: -12.5 });
    expect(acceptNumberKeystroke('-')).toEqual({ accept: true, emit: null });
  });

  it('keeps the decimal point while typing', () => {
    expect(simulateNumberTyping('0.1')).toEqual({ draft: '0.1', value: 0.1 });
    expect(simulateNumberTyping('.5')).toEqual({ draft: '.5', value: 0.5 });
    expect(simulateNumberTyping('-0.05')).toEqual({ draft: '-0.05', value: -0.05 });
  });

  it('accepts a Danish decimal comma', () => {
    expect(simulateNumberTyping('0,1')).toEqual({ draft: '0,1', value: 0.1 });
    expect(simulateNumberTyping('-12,5')).toEqual({ draft: '-12,5', value: -12.5 });
    expect(parseNumberDraft('3,25')).toBe(3.25);
    expect(normalizeNumberDraft('1,250.5')).toBe('1250.5');
  });

  it('accepts the Unicode minus sign and exponents', () => {
    expect(parseNumberDraft('−5')).toBe(-5);
    expect(simulateNumberTyping('1e-3').value).toBe(0.001);
  });

  it('ignores letters and other junk', () => {
    expect(simulateNumberTyping('1a2').draft).toBe('12');
    expect(acceptNumberKeystroke('abc')).toEqual({ accept: false, emit: null });
    expect(parseNumberDraft('')).toBeNull();
    expect(parseNumberDraft('-')).toBeNull();
  });

  it('formats and steps without float noise', () => {
    expect(formatNumberForInput(0.1 + 0.2)).toBe('0.3');
    expect(formatNumberForInput(0.15 / 12, 6)).toBe('0.0125');
    expect(formatNumberForInput(5 / 12, 6)).toBe('0.416667');
    expect(stepNumber(0.1, 0.2, 1)).toBe(0.3);
    expect(stepNumber(1, 1, -1, 1)).toBe(1);
    expect(stepNumber(20, 5, 1, undefined, 20)).toBe(20);
  });
});

describe('NumberInput model: pasted numbers with thousands separators (council R1)', () => {
  it('reads Danish and English grouping the same way', () => {
    expect(parseNumberDraft('1.250,5')).toBe(1250.5);
    expect(parseNumberDraft('1,250.5')).toBe(1250.5);
    expect(parseNumberDraft('-1.250.000')).toBe(-1250000);
    expect(parseNumberDraft('12,345,678')).toBe(12345678);
  });

  it('never turns an invalid mix into a wrong value', () => {
    expect(parseNumberDraft('1,25.5')).toBeNull();
    expect(parseNumberDraft('1.2.3')).toBeNull();
    expect(parseNumberDraft('1.250,5.0')).toBeNull();
  });

  it('keeps simple decimals unchanged', () => {
    expect(parseNumberDraft('0,1')).toBe(0.1);
    expect(parseNumberDraft('1.250')).toBe(1.25);
    expect(simulateNumberTyping('1.250,5')).toEqual({ draft: '1.250,5', value: 1250.5 });
  });
});

describe('NumberInput model: malformed numbers are not mistaken for unfinished ones (council R2)', () => {
  it('"1,25.5" can never become a number; "-" and "0," still can', () => {
    expect(isPartialNumberDraft('1,25.5')).toBe(false);
    expect(isPartialNumberDraft('-')).toBe(true);
    expect(isPartialNumberDraft('0,')).toBe(true);
  });
});

describe('number overflow (council round 4)', () => {
  it('"1e309" is invalid, not an unfinished number that silently keeps the old value', () => {
    expect(parseNumberDraft('1e309')).toBeNull();
    expect(isPartialNumberDraft('1e309')).toBe(false);
    expect(isPartialNumberDraft('1e3')).toBe(true);
  });
});

describe('exponent without a mantissa (council round 5)', () => {
  it('"e3" can never become a number, "1e" still can', () => {
    expect(isPartialNumberDraft('e3')).toBe(false);
    expect(isPartialNumberDraft('-e')).toBe(false);
    expect(isPartialNumberDraft('1e')).toBe(true);
    expect(isPartialNumberDraft('-.')).toBe(true);
  });
});

describe('spaces inside a number (council round 8)', () => {
  it('"1 2" is invalid, "1 250,5" is a thousands-grouped 1250.5', () => {
    expect(parseNumberDraft('1 2')).toBeNull();
    expect(isPartialNumberDraft('1 2')).toBe(false);
    expect(parseNumberDraft('1 250,5')).toBe(1250.5);
    expect(parseNumberDraft(' -12,5 ')).toBe(-12.5);
  });
});

describe('trailing decimal mark (merge with main)', () => {
  it('"0." is unfinished while typing but "12." / "12," finish as 12 on blur/Enter', () => {
    expect(parseNumberDraft('0.')).toBeNull();
    expect(isPartialNumberDraft('0.')).toBe(true);
    expect(commitNumberDraft('12.')).toBe(12);
    expect(commitNumberDraft('-12,')).toBe(-12);
    expect(commitNumberDraft('1e')).toBeNull();
    expect(commitNumberDraft('-')).toBeNull();
  });
});
