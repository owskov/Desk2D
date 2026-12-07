import { useState } from 'react';

/**
 * In-memory values of a dialog that handed its object over to canvas placement (PLACEENTITIES).
 *
 * The dialog stashes its fields when the user clicks "Place on Canvas →". If placement is cancelled
 * (Esc, "‹ Back to dialog", Cancel) the dialog reopens with the same values, so nothing typed is lost.
 * Once the object is placed the command clears the stash (`CommandActionResult.clearDialogDraft`).
 * Session only: nothing is persisted.
 */
const drafts = new Map<string, Record<string, unknown>>();

export function stashDialogDraft(key: string, values: Record<string, unknown>): void {
  drafts.set(key, values);
}

export function clearDialogDraft(key: string): void {
  drafts.delete(key);
}

/** Read the stashed values once, when the dialog mounts. */
export function useDialogDraft<T extends Record<string, unknown>>(key: string): Partial<T> {
  const [draft] = useState(() => (drafts.get(key) ?? {}) as Partial<T>);
  return draft;
}
