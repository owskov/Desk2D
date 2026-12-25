import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CommitNumberInput, NumberInput } from './NumberInput';
import { numberCommitChanged, parseNumberDraft, simulateNumberTyping } from './numberInputModel';

/**
 * A native <input type="number"> follows <html lang>: Chromium drops a typed or pasted comma when it is not the
 * locale's decimal mark, so "12,5" silently became 125 in a number field. Number fields use NumberInput instead,
 * where a decimal comma and a decimal point give the same number in every UI language.
 */
describe('decimal comma in number fields', () => {
  it('typed and pasted 12,5 give 12.5, like 12.5', () => {
    for (const text of ['12,5', '12.5']) {
      expect(simulateNumberTyping(text).value).toBe(12.5);
      expect(parseNumberDraft(text)).toBe(12.5);
    }
  });

  it('keeps the thousands rules NumberInput already had', () => {
    expect(parseNumberDraft('1.250,5')).toBe(1250.5);
    expect(parseNumberDraft('1,250.5')).toBe(1250.5);
    expect(parseNumberDraft('1,250')).toBe(1.25);
    expect(parseNumberDraft('1,25.5')).toBeNull();
  });

  it('commits a field that is left only for a real change', () => {
    expect(numberCommitChanged(undefined, 37)).toBe(false); // untouched or unfinished text
    expect(numberCommitChanged(37, 37)).toBe(false);
    expect(numberCommitChanged(37 + 1e-12, 37)).toBe(false);
    expect(numberCommitChanged(12.5, 37)).toBe(true);
    expect(numberCommitChanged(null, 37)).toBe(true); // emptied: the parent decides (e.g. "1:1" width)
    expect(numberCommitChanged(null, null)).toBe(false);
    expect(numberCommitChanged(5, null)).toBe(true);
    expect(numberCommitChanged(Number.NaN, 37)).toBe(false);
  });

  it('renders a text field with a decimal keyboard and the stored value with a point', () => {
    const commit = renderToStaticMarkup(createElement(CommitNumberInput, { value: 12.5, onCommit: vi.fn(), 'aria-label': 'Radius', step: 1 }));
    expect(commit).toMatch(/type="text"/);
    expect(commit).toMatch(/inputMode="decimal"|inputmode="decimal"/);
    expect(commit).toMatch(/data-number-input=""/);
    expect(commit).toMatch(/value="12\.5"/);
    expect(commit).not.toMatch(/\bmin=|\bmax=|\bstep=/);
    expect(renderToStaticMarkup(createElement(CommitNumberInput, { value: null, onCommit: vi.fn() }))).toMatch(/value=""/);
    const plain = renderToStaticMarkup(createElement(NumberInput, { value: '', onChange: vi.fn(), placeholder: 'Auto', 'aria-invalid': true }));
    expect(plain).toMatch(/value=""/);
    expect(plain).toMatch(/placeholder="Auto"/);
    expect(plain).toMatch(/aria-invalid="true"/); // a caller's own error flag (CAM cut depth) is kept
  });

  it('leaves no native number field in the app', () => {
    const sources = import.meta.glob<string>('../**/*.tsx', { eager: true, query: '?raw', import: 'default' });
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const nativeNumber = /<input\s(?:[^/]|\/(?!>))*?type=["']number["']/;
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const found = Object.entries(sources).flatMap(([file, text]) => (nativeNumber.test(code(text)) ? [file] : []));
    expect(found).toEqual([]);
  });
});
