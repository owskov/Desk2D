import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusNewField } from './focusNewField';

// A field that just opened (SketchDimValueBox, BlockFieldValueBox, the constraint value boxes): the cursor goes in
// with the value selected, and a late second try never selects or moves what the user is typing.
type FakeField = { tagName: string; value: string; isConnected: boolean; selects: number; focus: () => void; select: () => void; getAttribute: (n: string) => string | null };
const el = (f: FakeField | null) => f as unknown as HTMLInputElement | null;
const doc = { activeElement: null as FakeField | null };
const field = (value: string, testId: string | null = null): FakeField => {
  const f: FakeField = {
    tagName: 'INPUT', value, isConnected: true, selects: 0,
    focus: () => { doc.activeElement = f; },
    select: () => { f.selects++; },
    getAttribute: (n) => (n === 'data-testid' ? testId : null),
  };
  return f;
};

describe('focusNewField', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', doc);
    doc.activeElement = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('focuses and selects at once', () => {
    const box = field('50');
    focusNewField(() => el(box));
    expect(doc.activeElement).toBe(box);
    expect(box.selects).toBe(1);
  });

  it('typing before the second try: the typed text is never selected (a plain timer selected it)', () => {
    const box = field('50');
    focusNewField(() => el(box));
    box.value = '7';
    vi.runAllTimers();
    expect(box.selects).toBe(1);
    expect(doc.activeElement).toBe(box);
  });

  it('the opening press took the focus to the empty command line: the second try brings it back', () => {
    const box = field('50');
    const cli = field('', 'cli-input');
    focusNewField(() => el(box));
    doc.activeElement = cli;
    vi.runAllTimers();
    expect(doc.activeElement).toBe(box);
    expect(box.selects).toBe(2);
  });

  it('the user moved on to another field: the cursor stays there', () => {
    const box = field('50');
    const other = field('');
    focusNewField(() => el(box));
    doc.activeElement = other;
    vi.runAllTimers();
    expect(doc.activeElement).toBe(other);
  });

  it('later: a field drawn after the click gets the cursor on the second try, unless the user is already in it', () => {
    let box: FakeField | null = null;
    focusNewField(() => el(box), true);
    box = field('12');
    vi.runAllTimers();
    expect(doc.activeElement).toBe(box);
    const typed = field('12');
    focusNewField(() => el(typed), true);
    typed.focus();
    typed.value = '3';
    vi.runAllTimers();
    expect(typed.selects).toBe(0);
  });

  it('the cancel stops the second try', () => {
    const box = field('50');
    const cancel = focusNewField(() => el(box));
    doc.activeElement = null;
    cancel();
    vi.runAllTimers();
    expect(box.selects).toBe(1);
  });
});
