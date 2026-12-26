import { useLayoutEffect, useRef, type ChangeEvent, type KeyboardEvent } from 'react';

type Editor = HTMLInputElement | HTMLTextAreaElement;
type Snapshot = { text: string; caret: number };

// Chromium shares native undo history across the whole document. Keep these
// editors independent, including when returning to an empty, deleted draft.
export function useFieldHistory(value: string, apply: (text: string) => void, idleIsDrawing = false, separateLetters = false) {
  const history = useRef({
    text: value, undo: [] as Snapshot[], redo: [] as Snapshot[],
    group: '', last: 0, caret: 0,
  });
  const state = history.current;
  const reset = (text = '') => {
    state.text = text;
    state.undo.length = state.redo.length = 0;
    state.group = '';
  };
  // A submitted message, switched document or externally prepared command
  // starts a new edit session. Never restore text from a different context.
  useLayoutEffect(() => {
    if (state.text !== value) reset(value);
  }, [value]);

  const edit = (text: string, type = '', caret = text.length) => {
    const old = state.text;
    if (old === text) return;
    const now = performance.now();
    const before = type === 'deleteContentForward' ? caret : Math.max(0, caret + old.length - text.length);
    // A continuous run of typing can be an entire CAD label. Keep each insertion reversible,
    // but preserve a single paste or composition as a unit.
    const group = separateLetters && type === 'insertText' ? '' : /^(insertText|insertCompositionText|deleteContentBackward|deleteContentForward)$/.test(type) ? type : '';
    if (!group || state.group !== group || now - state.last > 1000 || state.caret !== before) {
      state.undo.push({ text: old, caret: Math.min(old.length, before) });
      if (state.undo.length > 100) state.undo.shift();
    }
    state.group = group;
    state.last = now;
    state.caret = caret;
    state.redo.length = 0;
    state.text = text;
    apply(text);
  };

  const onChange = (event: ChangeEvent<Editor>) => {
    const input = event.currentTarget;
    const type = (event.nativeEvent as InputEvent).inputType;
    if (!type) {
      // The guide dispatches a plain input event when preparing or cancelling.
      reset(input.value);
      apply(input.value);
    } else edit(input.value, type, input.selectionStart ?? input.value.length);
  };

  const hasHistory = () => !!(state.undo.length || state.redo.length);
  const onKeyDownCapture = (event: KeyboardEvent<Editor>) => {
    if (event.nativeEvent.isComposing) return;
    const key = event.key?.toLowerCase();
    // Replacing a selection, including Ctrl+A followed by typing, is a new edit.
    if (event.currentTarget.selectionStart !== event.currentTarget.selectionEnd || key === 'escape') state.group = '';
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (key !== 'z' && key !== 'y') return;
    if (idleIsDrawing && !value && !hasHistory()) return;
    event.preventDefault();
    event.stopPropagation();
    const redo = key === 'y' || event.shiftKey;
    const next = (redo ? state.redo : state.undo).pop();
    if (!next) return;
    const input = event.currentTarget;
    (redo ? state.undo : state.redo).push({ text: value, caret: input.selectionStart ?? value.length });
    state.group = '';
    state.text = next.text;
    apply(next.text);
    queueMicrotask(() => {
      if (document.activeElement === input && input.value === next.text) input.setSelectionRange(next.caret, next.caret);
    });
  };
  const endGroup = () => { state.group = ''; };
  return { edit, reset, hasHistory, handlers: { onChange, onKeyDownCapture, onBlur: endGroup, onPointerDown: endGroup } };
}
